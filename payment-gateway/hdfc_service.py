import base64
import logging

import httpx

from config import (
    HDFC_API_KEY,
    HDFC_BASE_URL,
    HDFC_MERCHANT_ID,
    HDFC_RESELLER_ID,
    PAYMENT_PAGE_CLIENT_ID,
    RETURN_URL,
)

logger = logging.getLogger(__name__)


def _build_headers(customer_id: str) -> dict:
    """Auth + identity headers required by every HDFC API call."""
    encoded_key = base64.b64encode(f"{HDFC_API_KEY}:".encode()).decode()
    return {
        "Authorization": f"Basic {encoded_key}",
        "x-merchantid": HDFC_MERCHANT_ID,
        "x-customerid": customer_id,
        "x-resellerid": HDFC_RESELLER_ID,
        "Content-Type": "application/json",
    }


async def create_session(
    order_id: str,
    amount: str,
    customer_id: str,
    customer_email: str,
    customer_phone: str,
) -> dict:
    """
    POST /session — creates an order and returns payment links.
    Returns the full HDFC response dict.
    """
    payload = {
        "order_id": order_id,
        "amount": amount,
        "customer_id": customer_id,
        "customer_email": customer_email,
        "customer_phone": customer_phone,
        "payment_page_client_id": PAYMENT_PAGE_CLIENT_ID,
        "return_url": RETURN_URL,
    }
    logger.info("Creating HDFC session for order_id=%s amount=%s", order_id, amount)

    async with httpx.AsyncClient() as client:
        resp = await client.post(
            f"{HDFC_BASE_URL}/session",
            headers=_build_headers(customer_id),
            json=payload,
            timeout=30.0,
        )
        resp.raise_for_status()
        data = resp.json()

    logger.info("HDFC session response: %s", data)
    return data


async def get_order_status(order_id: str) -> dict:
    """
    GET /orders/{order_id} — retrieves authoritative payment status.
    Must be called after user returns from HDFC (per HDFC docs).
    """
    logger.info("Checking order status for order_id=%s", order_id)

    async with httpx.AsyncClient() as client:
        resp = await client.get(
            f"{HDFC_BASE_URL}/orders/{order_id}",
            headers=_build_headers(""),
            timeout=30.0,
        )
        resp.raise_for_status()
        data = resp.json()

    logger.info("Order status for %s: %s", order_id, data)
    return data
