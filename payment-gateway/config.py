import os
from dotenv import load_dotenv

load_dotenv()

# Required — app crashes at import time if missing
HDFC_API_KEY: str = os.environ["HDFC_API_KEY"]
HDFC_MERCHANT_ID: str = os.environ["HDFC_MERCHANT_ID"]
RETURN_URL: str = os.environ["RETURN_URL"]

# Optional with defaults
HDFC_BASE_URL: str = os.getenv("HDFC_BASE_URL", "https://smartgateway.hdfcuat.bank.in")
HDFC_RESELLER_ID: str = os.getenv("HDFC_RESELLER_ID", "hdfc_reseller")
PAYMENT_PAGE_CLIENT_ID: str = os.getenv("PAYMENT_PAGE_CLIENT_ID", "hdfcmaster")
HDFC_RESPONSE_KEY: str = os.getenv("HDFC_RESPONSE_KEY", "")

# Database
DATABASE_URL: str = os.environ["DATABASE_URL"]

# Webhook auth (Juspay sends Basic Auth with webhook calls)
WEBHOOK_USERNAME: str = os.getenv("WEBHOOK_USERNAME", "webhook")
WEBHOOK_PASSWORD: str = os.getenv("WEBHOOK_PASSWORD", "secret123")
