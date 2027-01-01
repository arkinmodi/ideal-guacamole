import { useId, useState } from "react";
import type { SubmitEvent } from "react";
import type { AccountProfile } from "../shared/api.ts";
import { ApiError, post } from "./store.ts";

interface SignInProps {
    onSignIn: (profile: AccountProfile) => void;
}

/** Authenticates with the existing username and password API. */
export function SignInForm({
    onSignIn,
    onContinueAsGuest,
}: SignInProps & { onContinueAsGuest?: () => void }) {
    const passwordId = useId();
    const guestHintId = useId();
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    /** Submits the credentials and displays failures without clearing the form. */
    async function submit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget;
        const values = new FormData(form);
        setError("");
        setBusy(true);
        try {
            const { profile } = await post("sign-in", {
                username: String(values.get("username") ?? ""),
                password: String(values.get("password") ?? ""),
            });
            form.reset();
            setShowPassword(false);
            onSignIn(profile);
        } catch (error) {
            setError(
                error instanceof ApiError
                    ? error.message
                    : "Couldn’t reach the sign-in service. Try again when you’re connected.",
            );
        } finally {
            setBusy(false);
        }
    }

    return (
        <form className="auth-form" onSubmit={submit}>
            <label className="auth-field">
                <span>Username</span>
                <input
                    name="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                />
            </label>
            <div className="auth-field">
                <label htmlFor={passwordId}>Password</label>
                <div className="auth-password">
                    <input
                        id={passwordId}
                        name="password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        required
                    />
                    <button
                        type="button"
                        aria-label={
                            showPassword ? "Hide password" : "Show password"
                        }
                        aria-controls={passwordId}
                        onClick={() => setShowPassword(!showPassword)}
                    >
                        {showPassword ? "Hide" : "Show"}
                    </button>
                </div>
            </div>
            {error && (
                <p className="auth-error" role="alert">
                    {error}
                </p>
            )}
            <button className="auth-primary" type="submit" disabled={busy}>
                {busy ? "Signing in…" : "Sign in"}
            </button>
            {onContinueAsGuest && (
                <div className="auth-guest">
                    <button
                        type="button"
                        className="auth-secondary"
                        aria-describedby={guestHintId}
                        disabled={busy}
                        onClick={onContinueAsGuest}
                    >
                        Continue as guest
                    </button>
                    <p id={guestHintId}>
                        Try sample data. Guest edits stay in this browser.
                    </p>
                </div>
            )}
        </form>
    );
}

/** Presents the first screen with account sign-in and the local guest option. */
export function SignInScreen({
    onSignIn,
    onContinueAsGuest,
}: SignInProps & { onContinueAsGuest: () => void }) {
    return (
        <main className="auth-page">
            <section className="auth-card" aria-labelledby="sign-in-heading">
                <div className="auth-wordmark">
                    <img src="/icon-192.png" width="34" height="34" alt="" />
                    <span>Ideal Guacamole</span>
                </div>
                <h1 id="sign-in-heading">Sign in</h1>
                <p className="auth-intro">Sync your meal log across devices.</p>
                <SignInForm
                    onSignIn={onSignIn}
                    onContinueAsGuest={onContinueAsGuest}
                />
            </section>
        </main>
    );
}
