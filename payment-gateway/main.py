import json
import logging
import secrets
import uuid

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import hdfc_service
from config import WEBHOOK_PASSWORD, WEBHOOK_USERNAME
from database import Transaction, User, get_db, init_db

# --------------- Logging ---------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(name)s | %(levelname)s | %(message)s",
)
logger = logging.getLogger(__name__)

# --------------- App ---------------
app = FastAPI(title="HDFC Payment Gateway Wrapper")


@app.on_event("startup")
async def startup():
    await init_db()
    logger.info("Database tables created")


# --------------- Serve static frontend ---------------
app.mount("/static", StaticFiles(directory="static"), name="static")


# --------------- Models ---------------
class RegisterRequest(BaseModel):
    name: str
    email: str


class BuyCreditsRequest(BaseModel):
    email: str
    amount: float = Field(..., gt=0)
    customer_phone: str


class PaymentResponse(BaseModel):
    status: str
    order_id: str
    payment_url: str


# --------------- Frontend Pages ---------------
@app.get("/", response_class=HTMLResponse)
async def index():
    with open("static/index.html", "r") as f:
        return HTMLResponse(content=f.read())


@app.get("/dashboard", response_class=HTMLResponse)
async def dashboard_page():
    with open("static/dashboard.html", "r") as f:
        return HTMLResponse(content=f.read())


# --------------- API: Register User ---------------
@app.post("/api/register")
async def register_user(req: RegisterRequest, db: AsyncSession = Depends(get_db)):
    # Check if user already exists
    result = await db.execute(select(User).where(User.email == req.email))
    existing = result.scalar_one_or_none()
    if existing:
        return JSONResponse(content={
            "id": existing.id,
            "name": existing.name,
            "email": existing.email,
            "credits": existing.credits,
            "message": "Welcome back!",
        })

    user = User(name=req.name, email=req.email, credits=0)
    db.add(user)
    await db.commit()
    await db.refresh(user)

    logger.info("New user registered: %s (%s)", user.name, user.email)
    return JSONResponse(content={
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "credits": user.credits,
        "message": "Registered successfully!",
    })


# --------------- API: Get User Info ---------------
@app.get("/api/user")
async def get_user(email: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).where(User.email == email))
    user = result.scalar_one_or_none()
    if not user:
        return JSONResponse(status_code=404, content={"error": "User not found"})
    return JSONResponse(content={
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "credits": user.credits,
    })


# --------------- API: Buy Credits (Initiate Payment) ---------------
@app.post("/api/buy-credits", response_model=PaymentResponse)
async def buy_credits(req: BuyCreditsRequest, db: AsyncSession = Depends(get_db)):
    # Find user
    result = await db.execute(select(User).where(User.email == req.email))
    user = result.scalar_one_or_none()
    if not user:
        return JSONResponse(status_code=404, content={"error": "User not found"})

    # 100 INR = 100 credits
    credits_to_add = req.amount

    # Generate unique order_id (max 20 chars)
    order_id = f"ORD{uuid.uuid4().hex[:17].upper()}"

    # Create transaction record
    txn = Transaction(
        order_id=order_id,
        user_id=user.id,
        amount=req.amount,
        credits_purchased=credits_to_add,
        status="PENDING",
    )
    db.add(txn)
    await db.commit()

    # Call HDFC Session API
    hdfc_resp = await hdfc_service.create_session(
        order_id=order_id,
        amount=str(req.amount),
        customer_id=str(user.id),
        customer_email=user.email,
        customer_phone=req.customer_phone,
    )

    payment_url = hdfc_resp["payment_links"]["web"]

    logger.info("=== PAYMENT URL (open in browser) ===")
    logger.info(payment_url)
    logger.info("Order: %s | User: %s | Amount: %s INR | Credits: %s", order_id, user.email, req.amount, credits_to_add)
    logger.info("=====================================")

    return PaymentResponse(
        status=hdfc_resp["status"],
        order_id=order_id,
        payment_url=payment_url,
    )


# --------------- Landing Page (post-payment redirect) ---------------
async def _handle_landing(request: Request, db: AsyncSession):
    # HDFC may send order_id as query param or in POST form body
    order_id = request.query_params.get("order_id")

    if not order_id and request.method == "POST":
        try:
            form = await request.form()
            form_dict = dict(form)
            logger.info("Landing page POST form data: %s", form_dict)
            # HDFC/Juspay may use "order_id" or "orderId"
            order_id = form_dict.get("order_id") or form_dict.get("orderId")
            # If still no order_id, try reading from the signature/status fields
            if not order_id:
                # Try JSON body as fallback
                body = await request.body()
                logger.info("Landing page POST raw body: %s", body.decode(errors="replace"))
        except Exception as e:
            logger.error("Error parsing landing page POST: %s", e)

    # If still no order_id, try to find the most recent PENDING transaction
    if not order_id:
        logger.info("No order_id found in redirect, looking up most recent PENDING transaction")
        result = await db.execute(
            select(Transaction)
            .where(Transaction.status == "PENDING")
            .order_by(Transaction.created_at.desc())
            .limit(1)
        )
        txn = result.scalar_one_or_none()
        if txn:
            order_id = txn.order_id
            logger.info("Found recent PENDING order: %s", order_id)

    if order_id:
        try:
            order_status = await hdfc_service.get_order_status(order_id)
            logger.info("Landing page — order status: %s", order_status)

            # Update transaction based on order status
            hdfc_status = order_status.get("status", "")
            result = await db.execute(select(Transaction).where(Transaction.order_id == order_id))
            txn = result.scalar_one_or_none()
            if txn and txn.status == "PENDING":
                txn.hdfc_status = hdfc_status
                if hdfc_status in ("CHARGED", "AUTO_REFUNDED"):
                    txn.status = "SUCCESS"
                    user_result = await db.execute(select(User).where(User.id == txn.user_id))
                    user = user_result.scalar_one_or_none()
                    if user:
                        user.credits += txn.credits_purchased
                        logger.info("Credits updated for %s: +%s (total: %s)", user.email, txn.credits_purchased, user.credits)
                elif hdfc_status in ("AUTHENTICATION_FAILED", "AUTHORIZATION_FAILED", "JUSPAY_DECLINED"):
                    txn.status = "FAILED"
                await db.commit()
        except Exception as e:
            logger.error("Failed to check order status for %s: %s", order_id, e)

    with open("static/landing.html", "r") as f:
        return HTMLResponse(content=f.read())


@app.get("/landing-page", response_class=HTMLResponse)
async def landing_page_get(request: Request, db: AsyncSession = Depends(get_db)):
    return await _handle_landing(request, db)


@app.post("/landing-page", response_class=HTMLResponse)
async def landing_page_post(request: Request, db: AsyncSession = Depends(get_db)):
    return await _handle_landing(request, db)


# --------------- Webhook: Data Ready ---------------
def _verify_webhook_auth(request: Request):
    """Verify Basic Auth from Juspay webhook calls."""
    import base64
    auth = request.headers.get("authorization", "")
    if auth.startswith("Basic "):
        decoded = base64.b64decode(auth[6:]).decode()
        username, _, password = decoded.partition(":")
        if secrets.compare_digest(username, WEBHOOK_USERNAME) and secrets.compare_digest(password, WEBHOOK_PASSWORD):
            return True
    return False


@app.post("/data-ready")
async def data_ready(request: Request, db: AsyncSession = Depends(get_db)):
    if not _verify_webhook_auth(request):
        raise HTTPException(status_code=401, detail="Unauthorized")

    body = await request.json()

    event_name = body.get("event_name", "unknown")
    content = body.get("content", {})
    order_data = content.get("order", {})
    order_id = order_data.get("order_id", "unknown")
    hdfc_status = order_data.get("status", "unknown")

    logger.info("=== WEBHOOK RECEIVED ===")
    logger.info("Event: %s | Order: %s | HDFC Status: %s", event_name, order_id, hdfc_status)
    logger.info("Full payload: %s", body)
    logger.info("========================")

    # Find the transaction
    result = await db.execute(select(Transaction).where(Transaction.order_id == order_id))
    txn = result.scalar_one_or_none()

    if not txn:
        logger.warning("Webhook for unknown order_id: %s", order_id)
        return JSONResponse(content={"status": "ignored", "reason": "unknown order"})

    # Update transaction
    txn.hdfc_status = hdfc_status
    txn.webhook_payload = json.dumps(body)

    if event_name == "ORDER_SUCCEEDED" or hdfc_status == "CHARGED":
        txn.status = "SUCCESS"

        # Add credits to user
        user_result = await db.execute(select(User).where(User.id == txn.user_id))
        user = user_result.scalar_one_or_none()
        if user:
            user.credits += txn.credits_purchased
            logger.info("Credits updated for %s: +%s (total: %s)", user.email, txn.credits_purchased, user.credits)
    else:
        txn.status = "FAILED"
        logger.info("Payment failed for order %s", order_id)

    await db.commit()

    return JSONResponse(content={"status": "received"})
