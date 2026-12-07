'use client';

import Script from 'next/script';
import { useEffect, useRef, useState, type FormEvent } from 'react';

type RecaptchaApi = { ready: (callback: () => void) => void; execute: (siteKey: string, options: { action: string }) => Promise<string> };
declare global {
  interface Window {
    grecaptcha?: RecaptchaApi;
    ___grecaptcha_cfg?: { fns?: Array<() => void> };
  }
}

const apiUrl = process.env.NEXT_PUBLIC_FORMS_API_URL;
const formId = process.env.NEXT_PUBLIC_FORM_ID;
const siteKey = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;
const configured = Boolean(apiUrl && formId && siteKey);
const errorMessage = 'We could not send your request. Please try again or contact Kyzen directly.';
const logPrefix = '[Kyzen contact form]';

function formatPhone(digits: string) {
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function formatPhoneInput(event: FormEvent<HTMLInputElement>) {
  const input = event.currentTarget;
  const cursor = input.selectionStart ?? input.value.length;
  const digitsBeforeCursor = input.value.slice(0, cursor).replace(/\D/g, '').length;
  const digits = input.value.replace(/\D/g, '').slice(0, 10);
  input.value = formatPhone(digits);
  let position = 0;
  let seen = 0;
  while (position < input.value.length && seen < Math.min(digitsBeforeCursor, digits.length)) {
    if (/\d/.test(input.value[position])) seen++;
    position++;
  }
  input.setSelectionRange(position, position);
}

function logMissingConfiguration() {
  const missing = [
    !apiUrl && 'NEXT_PUBLIC_FORMS_API_URL',
    !formId && 'NEXT_PUBLIC_FORM_ID',
    !siteKey && 'NEXT_PUBLIC_RECAPTCHA_SITE_KEY',
  ].filter(Boolean);
  if (missing.length) console.warn(logPrefix, 'Submission disabled: missing configuration.', { missing });
}

function recaptchaToken(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('Request timed out'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    const execute = () => {
      if (signal.aborted) return;
      if (!window.grecaptcha || !siteKey) {
        signal.removeEventListener('abort', abort);
        reject(new Error('reCAPTCHA unavailable'));
        return;
      }
      try {
        window.grecaptcha.execute(siteKey, { action: 'contact_form' })
          .then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
      } catch (error) {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    };
    if (window.grecaptcha) window.grecaptcha.ready(execute);
    else (window.___grecaptcha_cfg ??= {}).fns ??= [];
    if (!window.grecaptcha) window.___grecaptcha_cfg!.fns!.push(execute);
  });
}

export function ContactForm({ compact = false }: { compact?: boolean }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [status, setStatus] = useState('');
  const [sending, setSending] = useState(false);
  const [loadRecaptcha, setLoadRecaptcha] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    logMissingConfiguration();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (submitting.current || !form.reportValidity()) return;
    const data = new FormData(form);
    if (!configured) {
      logMissingConfiguration();
      setStatus('The form is temporarily unavailable. Please contact Kyzen directly.');
      return;
    }
    const name = String(data.get('name') || '').trim();
    const message = String(data.get('message') || '').trim();
    let phone = String(data.get('phone') || '').replace(/\D/g, '');
    const nameInput = form.elements.namedItem('name') as HTMLInputElement;
    const phoneInput = form.elements.namedItem('phone') as HTMLInputElement;
    const messageInput = form.elements.namedItem('message') as HTMLTextAreaElement;
    const controlCharacters = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
    nameInput.setCustomValidity(name.length < 2 || controlCharacters.test(name) ? 'Enter a valid name of at least 2 characters.' : '');
    phoneInput.setCustomValidity(!/^[2-9]\d{2}[2-9]\d{6}$/.test(phone) ? 'Enter a valid 10-digit US phone number.' : '');
    messageInput.setCustomValidity(message.length < 10 || controlCharacters.test(message) ? 'Enter at least 10 characters about your goals.' : '');
    if (!form.reportValidity()) {
      console.warn(logPrefix, 'Submission stopped by field validation.', { invalidFields: [nameInput, phoneInput, messageInput].filter(input => !input.validity.valid).map(input => input.name) });
      setStatus('Please check the highlighted fields.');
      return;
    }
    submitting.current = true;
    setSending(true);
    setLoadRecaptcha(true);
    setStatus('Sending your request…');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    const value = (name: string) => String(data.get(name) || '').trim();
    let stage: 'recaptcha' | 'api' = 'recaptcha';
    try {
      console.info(logPrefix, 'Getting reCAPTCHA token.');
      const token = await recaptchaToken(controller.signal);
      console.info(logPrefix, 'reCAPTCHA completed; sending request to forms API.');
      stage = 'api';
      const response = await fetch(apiUrl!, {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ formId, name: value('name'), email: value('email'), phone: value('phone'), message: value('message'), fields: {}, honeypot: value('honeypot'), recaptchaToken: token }),
      });
      if (!response.ok) {
        // Only log recognized worker errors; never log submitted data or arbitrary response text.
        const knownErrors = new Set(['Invalid form', 'Forbidden', 'Unable to verify submission', 'Unable to send message', 'Invalid request fields', 'Enter a valid name', 'Enter a valid email address', 'Enter a valid 10-digit US phone number', 'Message must be between 10 and 3000 characters', 'Invalid custom fields']);
        let workerError: string | undefined;
        try {
          const body: unknown = await response.json();
          if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' && knownErrors.has(body.error)) workerError = body.error;
        } catch { /* Some errors have no readable JSON response. */ }
        console.error(logPrefix, 'Forms API rejected the request.', { status: response.status, workerError });
        setStatus(errorMessage);
        return;
      }
      console.info(logPrefix, 'Forms API accepted the request.', { status: response.status });
      form.reset();
      setStatus('Thank you. Your consultation request has been sent to Kyzen. We’ll be in touch.');
    } catch (error) {
      console.error(logPrefix, 'Submission failed.', { stage, timedOut: controller.signal.aborted, errorType: error instanceof Error ? error.name : 'unknown' });
      setStatus(errorMessage);
    }
    finally { window.clearTimeout(timeout); submitting.current = false; setSending(false); }
  }

  return <>
    {configured && loadRecaptcha && <Script id="google-recaptcha-v3" src={`https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(siteKey!)}`} strategy="afterInteractive" onError={() => console.error(logPrefix, 'reCAPTCHA script failed to load. Check the site key, network, and browser extensions.')} />}
    <form ref={formRef} onSubmit={submit} onInput={event => { const target = event.target; if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) target.setCustomValidity(''); }} onFocusCapture={() => setLoadRecaptcha(true)} onPointerDownCapture={() => setLoadRecaptcha(true)} className={compact ? 'contact-form compact-form' : 'contact-form'}>
      <p className="eyebrow">Your consultation</p>
      <div className="grid gap-x-5 md:grid-cols-2"><label htmlFor="name">Full name<input id="name" name="name" autoComplete="name" placeholder="Full name" required maxLength={100} /></label><label htmlFor="phone">Phone<input id="phone" name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="(512) 555-0123" required pattern="\([2-9][0-9]{2}\) [2-9][0-9]{2}-[0-9]{4}" title="Enter a valid 10-digit US phone number." onInput={formatPhoneInput} /></label></div>
      <label htmlFor="email">Email address<input id="email" name="email" type="email" autoComplete="email" inputMode="email" spellCheck={false} placeholder="you@example.com" required maxLength={200} pattern="[^\s@]+@[^\s@.]+(\.[^\s@.]+)+" title="Enter a valid email address, such as you@example.com." /></label>
      <label htmlFor="message">What are you working toward?<textarea id="message" name="message" rows={compact ? 2 : 4} required maxLength={2000} placeholder="Tell us about your goals" /></label>
      <label aria-hidden="true" className="absolute left-[-10000px] top-auto h-px w-px overflow-hidden">Website<input name="honeypot" tabIndex={-1} autoComplete="off" /></label>
      {configured ? <p className="small muted mb-5">This form is protected by reCAPTCHA and the Google <a href="https://policies.google.com/privacy">Privacy Policy</a> and <a href="https://policies.google.com/terms">Terms of Service</a> apply.</p> : <p className="small muted mb-5">The form is temporarily unavailable. Please contact Kyzen directly.</p>}
      <button className="button w-full" type="submit" disabled={sending || !configured}>{sending ? 'Sending…' : 'Send consultation request'} <span aria-hidden="true">↗</span></button>
      <p role="status" aria-live="polite" className="form-status mt-4">{status}</p>
    </form>
  </>;
}
