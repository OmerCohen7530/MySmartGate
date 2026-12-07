'use client';

import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { secondaryButtonClass } from './ui';

/** The controller's setup portal (soft AP, captive DNS). */
const PORTAL_URL = 'http://192.168.4.1/';

/**
 * Gets the pairing code from the app into the ESP32 setup page without memorising it. iOS closes
 * its Wi-Fi login sheet when you switch apps, so: copy the code first and paste it there, or (if the
 * sheet closed) open the portal from here with the code already filled in.
 */
export function PairingHandoff({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <div className="space-y-2 text-start">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={copy} className={cn(secondaryButtonClass, 'w-full')}>
          {copied ? <Check className="h-5 w-5 text-emerald-400" aria-hidden /> : <Copy className="h-5 w-5" aria-hidden />}
          {copied ? 'Copied' : 'Copy code'}
        </button>
        <a
          href={`${PORTAL_URL}?code=${encodeURIComponent(code)}`}
          target="_blank"
          rel="noreferrer"
          className={cn(secondaryButtonClass, 'w-full')}
        >
          <ExternalLink className="h-5 w-5" aria-hidden /> Open setup page
        </a>
      </div>
      <p className="text-xs text-white/40">
        Copy the code, then join the <span className="font-mono">MySmartGate-Setup</span> Wi-Fi and paste it in the page
        that opens. If that page closed, stay on <span className="font-mono">MySmartGate-Setup</span>, come back here and tap{' '}
        <span className="text-white/60">Open setup page</span>: the code is filled in for you.
      </p>
    </div>
  );
}
