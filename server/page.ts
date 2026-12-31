import type { FastifyReply } from 'fastify';

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The few pages a browser sees: signing in and approving chatbots. Everything else is in the Android app. */
export function page(reply: FastifyReply, title: string, body: string, status = 200, { formTarget = '', openApp = '' } = {}): FastifyReply {
  return reply
    .code(status)
    .header('content-security-policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${formTarget}; frame-ancestors 'none'; base-uri 'none'`)
    .header('cache-control', 'no-store')
    .type('text/html; charset=utf-8')
    .send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">${openApp && `<meta http-equiv="refresh" content="0;url=${escapeHtml(openApp)}">`}<title>${title} - Hisab</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:27rem;margin:12vh auto;padding:0 1.25rem}h1{font-size:1.4rem;line-height:1.25}
button,.button{font:inherit;font-weight:600;padding:.6rem 1.1rem;border-radius:.5rem;border:1px solid #0b6b57;background:transparent;color:inherit;margin:0 .5rem 0 0;cursor:pointer;display:inline-block;text-decoration:none}.main{background:#0b6b57;color:#fff}</style>
<h1>${title}</h1>${body}</html>`);
}
