import { ArrowLeft, ArrowRight, Search, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button.tsx";
import { Card, CardBody } from "../components/common/Card.tsx";
import { PhoneNumberField } from "../components/common/PhoneNumberField.tsx";
import { retrievePublicGuestBooking } from "../services/publicApi.ts";
import {
  DEFAULT_PHONE_COUNTRY,
  validateContactEmail,
  validateContactPhone,
} from "../utils/authValidation.ts";
import { saveGuestBookingTokenWithResult } from "../utils/guestTokenStorage.ts";

export function BookingLookupPage() {
  const navigate = useNavigate();

  const [bookingReference, setBookingReference] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneCountry, setPhoneCountry] = useState<string>(DEFAULT_PHONE_COUNTRY);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const cleanedRef = bookingReference.trim().toUpperCase();
    if (!cleanedRef) {
      setError("Please enter your booking reference (for example, HGR-...).");
      return;
    }

    const emailCheck = validateContactEmail(email);
    if (emailCheck.error) {
      setError(emailCheck.error);
      return;
    }

    const phoneCheck = validateContactPhone(phone, phoneCountry);
    if (phoneCheck.error) {
      setError(phoneCheck.error);
      return;
    }

    setSubmitting(true);
    try {
      const resp = await retrievePublicGuestBooking({
        booking_reference: cleanedRef,
        email: emailCheck.value,
        phone: phoneCheck.value,
        phone_country: phoneCountry,
      });

      const tokenSave = saveGuestBookingTokenWithResult(
        resp.booking.booking_reference,
        resp.guest_token,
        resp.guest_token_expires_at
      );

      const refEncoded = encodeURIComponent(resp.booking.booking_reference);
      const needsPayment =
        resp.booking.booking_source === "online" &&
        resp.booking.status === "confirmed" &&
        resp.booking.payment_status !== "paid" &&
        resp.booking.outstanding_balance > 0;

      navigate(
        needsPayment
          ? `/bookings/${refEncoded}/payment`
          : `/bookings/${refEncoded}/confirmation`,
        {
          state: {
            booking: resp.booking,
            tokenSaved: tokenSave.persistedToSessionStorage,
            tokenRetainedInMemory: tokenSave.retainedInMemory,
          },
        }
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No reservation matched the provided booking reference, email, and phone number."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <section className="page-hero-band">
        <div className="container">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow" style={{ color: "var(--color-accent-on-dark)" }}>
              Guest Reservation Lookup
            </span>
            <h1>Retrieve Your Booking</h1>
            <p>
              Enter your booking reference along with the email address and mobile number used when
              booking to check reservation status, payment details, and confirmation.
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container detail-main-col" style={{ maxWidth: "640px" }}>
          <div className="detail-back-row">
            <ButtonLink to="/categories" variant="ghost" size="sm">
              <ArrowLeft size={16} aria-hidden="true" />
              Browse Rooms &amp; Book Now
            </ButtonLink>
          </div>

          <Card>
            <CardBody className="detail-card-body">
              <div className="avail-header">
                <Search size={20} className="avail-header-icon" aria-hidden="true" />
                <h2>Find Reservation Details</h2>
              </div>

              {error ? (
                <div className="avail-banner avail-banner-error" role="alert">
                  {error}
                </div>
              ) : null}

              <form onSubmit={handleSubmit} className="avail-form" noValidate>
                <div className="field-group">
                  <label htmlFor="lookup-booking-reference" className="field-label">
                    Booking Reference *
                  </label>
                  <input
                    id="lookup-booking-reference"
                    type="text"
                    className="input"
                    placeholder="e.g. HGR-A1B2C3D4E5F6"
                    value={bookingReference}
                    onChange={(e) => setBookingReference(e.target.value.toUpperCase())}
                    disabled={submitting}
                    required
                  />
                </div>

                <div className="field-group">
                  <label htmlFor="lookup-guest-email" className="field-label">
                    Email Address *
                  </label>
                  <input
                    id="lookup-guest-email"
                    type="email"
                    className="input"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={submitting}
                    required
                  />
                </div>

                <div className="field-group">
                  <label htmlFor="lookup-guest-phone" className="field-label">
                    Mobile Number *
                  </label>
                  <PhoneNumberField
                    id="lookup-guest-phone"
                    phone={phone}
                    phoneCountry={phoneCountry}
                    onCountryChange={setPhoneCountry}
                    onPhoneChange={setPhone}
                    disabled={submitting}
                    required
                  />
                </div>

                <div className="booking-actions-row">
                  <Button type="submit" variant="primary" disabled={submitting}>
                    {submitting ? "Retrieving Reservation..." : "Retrieve Booking"}
                    <ArrowRight size={16} aria-hidden="true" />
                  </Button>
                </div>
              </form>

              <div className="rate-subtext" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <ShieldCheck size={14} aria-hidden="true" />
                Protected lookup: booking reference, email, and mobile number must match the reservation.
              </div>
            </CardBody>
          </Card>
        </div>
      </section>
    </>
  );
}
