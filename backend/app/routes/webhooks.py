from flask import Blueprint, jsonify, request

from app.services.online_payment_service import process_razorpay_webhook

webhooks_bp = Blueprint("webhooks", __name__, url_prefix="/api/webhooks")


@webhooks_bp.route("/payments/razorpay", methods=["POST"])
def receive_razorpay_webhook():
    """Verify raw-body X-Razorpay-Signature and process Razorpay webhook events idempotently."""
    raw_body = request.get_data(cache=False)
    signature = request.headers.get("X-Razorpay-Signature")
    event_id = request.headers.get("X-Razorpay-Event-Id")

    body, status_code, err = process_razorpay_webhook(
        raw_body=raw_body,
        signature=signature,
        event_id=event_id,
    )
    if err is not None:
        return err
    return jsonify(body), status_code or 200
