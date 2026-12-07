'use client';

import Script from 'next/script';
import { useEffect, useRef, useState, type FormEvent } from 'react';

type Draft = { name: string; email: string; phone: string; goals: string };
type RecaptchaApi = { ready: (callback: () => void) => void; execute: (siteKey: string, options: { action: string }) => Promise<string> };
declare global {
  interface Window {
    grecaptcha?: RecaptchaApi;
    ___grecaptcha_cfg?: { fns?: Array<() => void> };
  }
}

const draftKey = 'kyzen-consultation-draft';
const apiUrl = process.env.NEXT_PUBLIC_FORMS_API_URL;
const formId = process.env.NEXT_PUBLIC_FORM_ID;
const siteKey = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;
const configured = Boolean(apiUrl && formId && siteKey);
const errorMessage = 'We could not send your request. Please try again or contact Kyzen directly.';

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
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) || 'null') as Partial<Draft> | null;
      if (draft && formRef.current) {
        for (const field of ['name', 'email', 'phone', 'goals'] as const) {
          const input = formRef.current.elements.namedItem(field) as HTMLInputElement | HTMLTextAreaElement | null;
          if (input && typeof draft[field] === 'string') input.value = draft[field];
        }
        setStatus('Your saved draft is ready to edit. No request has been sent.');
      }
    } catch { /* Ignore unavailable storage or invalid drafts. */ }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (submitting.current || !form.reportValidity()) return;
    const data = new FormData(form);
    if (!configured) {
      try {
        localStorage.setItem(draftKey, JSON.stringify(Object.fromEntries(data)));
        setStatus('Draft saved on this device. No request has been sent.');
      } catch { setStatus('Your browser could not save this draft. Please keep a copy of your details.'); }
      return;
    }
    submitting.current = true;
    setSending(true);
    setLoadRecaptcha(true);
    setStatus('Sending your request…');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    const value = (name: string) => String(data.get(name) || '').trim();
    try {
      const token = await recaptchaToken(controller.signal);
      const response = await fetch(apiUrl!, {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ formId, name: value('name'), email: value('email'), phone: value('phone'), message: value('goals'), fields: {}, honeypot: value('honeypot'), recaptchaToken: token }),
      });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      form.reset();
      try { localStorage.removeItem(draftKey); } catch { /* Submission has already succeeded. */ }
      setStatus('Thank you. Your consultation request has been sent to Kyzen. We’ll be in touch.');
    } catch { setStatus(errorMessage); }
    finally { window.clearTimeout(timeout); submitting.current = false; setSending(false); }
  }

  return <>
    {configured && loadRecaptcha && <Script id="google-recaptcha-v3" src={`https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(siteKey!)}`} strategy="afterInteractive" />}
    <form ref={formRef} onSubmit={submit} onFocusCapture={() => setLoadRecaptcha(true)} onPointerDownCapture={() => setLoadRecaptcha(true)} className={compact ? 'contact-form compact-form' : 'contact-form'}>
      <p className="eyebrow">Your consultation</p>
      <div className="grid gap-x-5 md:grid-cols-2"><label htmlFor="name">Full name<input id="name" name="name" autoComplete="name" placeholder="Full name" required maxLength={100} /></label><label htmlFor="phone">Phone <span className="muted">(optional)</span><input id="phone" name="phone" type="tel" autoComplete="tel" placeholder="Phone number" maxLength={40} /></label></div>
      <label htmlFor="email">Email address<input id="email" name="email" type="email" autoComplete="email" placeholder="Email address" required maxLength={200} /></label>
      <label htmlFor="goals">What are you working toward?<textarea id="goals" name="goals" rows={compact ? 2 : 4} maxLength={2000} placeholder="Your goals / notes (optional)" /></label>
      <label aria-hidden="true" className="absolute left-[-10000px] top-auto h-px w-px overflow-hidden">Website<input name="honeypot" tabIndex={-1} autoComplete="off" /></label>
      {configured ? <p className="small muted mb-5">This form is protected by reCAPTCHA and the Google <a href="https://policies.google.com/privacy">Privacy Policy</a> and <a href="https://policies.google.com/terms">Terms of Service</a> apply.</p> : <p className="small muted mb-5">This draft stays on your device. To book a consultation, contact Kyzen directly.</p>}
      <button className="button w-full" type="submit" disabled={sending}>{sending ? 'Sending…' : configured ? 'Send consultation request' : 'Save consultation draft'} <span aria-hidden="true">↗</span></button>
      <p role="status" aria-live="polite" className="form-status mt-4">{status}</p>
    </form>
  </>;
}
