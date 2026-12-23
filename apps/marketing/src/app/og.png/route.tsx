import { ImageResponse } from 'next/og';

import { OG_IMAGE, site } from '@/lib/site';

export const dynamic = 'force-static';

/**
 * The default social card, rendered once at build time to `out/og.png` (a real
 * extension, so any static host serves it as image/png). No web fonts are
 * fetched: the renderer's built-in sans is used.
 */
export function GET() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: 72,
          background: 'linear-gradient(135deg, #eef2ff 0%, #ffffff 60%)',
          color: '#141a2b',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <div style={{ width: 64, height: 64, borderRadius: 16, background: '#4338ca', display: 'flex' }} />
          <div style={{ display: 'flex', fontSize: 40, fontWeight: 700 }}>{site.name}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', fontSize: 68, fontWeight: 700, lineHeight: 1.1, maxWidth: 980 }}>Your whole recruiting desk, from requirement to invoice</div>
          <div style={{ display: 'flex', fontSize: 30, color: '#4b5563' }}>{`${site.tagline}. INR and USD pricing, GST invoices.`}</div>
        </div>
      </div>
    ),
    { width: OG_IMAGE.width, height: OG_IMAGE.height },
  );
}
