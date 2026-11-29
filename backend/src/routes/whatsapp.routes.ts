import { Router, Request, Response } from 'express';
import { maskPhone, normalizePhone } from '../lib/phone';
import { isAllowedTwilioMediaUrl } from '../services/media.service';
import { findMemberByPhone } from '../services/members.service';
import { verifyTwilioSignature } from '../middleware/twilio-signature';
import type { IncomingMessageJob } from '../workers/handlers';

const EMPTY_TWIML = '<Response></Response>';

/**
 * POST /webhook/whatsapp — Twilio sends application/x-www-form-urlencoded.
 *
 * Order of checks:
 *   1. Twilio signature (middleware)                 → 403 if forged
 *   2. Sender is a registered member                 → ignored (200) if unknown
 *   3. Store the message in Postgres, then queue it  → 500 only if the database write fails
 *   4. Answer 200 (<100 ms); AI work happens in the worker
 *
 * `enqueue` is injected so tests can run without Redis.
 */
export function createWhatsAppRouter(enqueue: (job: IncomingMessageJob) => Promise<void>) {
  const router = Router();

  router.post('/', verifyTwilioSignature, async (req: Request, res: Response) => {
    const body = req.body || {};
    const messageSid: string | undefined = body.MessageSid;
    const phone = normalizePhone(body.From);

    if (!messageSid || !phone || !/^[A-Za-z0-9]{10,64}$/.test(messageSid)) {
      return res.status(400).send('Invalid Twilio payload');
    }

    // 2. Only registered numbers may use the bot. Unknown senders get 200 so Twilio does not retry.
    const member = await findMemberByPhone(phone);
    if (!member) {
      console.warn(`🚫 ignoring message from unregistered number ${maskPhone(phone)}`);
      return res.type('text/xml').send(EMPTY_TWIML);
    }

    // Classify. Media from outside api.twilio.com is never fetched.
    const numMedia = parseInt(body.NumMedia || '0', 10) || 0;
    const mediaType: string = String(body.MediaContentType0 || '');
    const mediaUrl: string | undefined = body.MediaUrl0;
    let kind: IncomingMessageJob['kind'] = 'text';
    if (numMedia > 0) {
      if (!isAllowedTwilioMediaUrl(mediaUrl)) {
        console.warn('🚫 refusing media URL outside api.twilio.com');
        kind = 'other';
      } else if (mediaType.startsWith('audio/')) kind = 'audio';
      else if (mediaType.startsWith('image/')) kind = 'image';
      else kind = 'other';
    }

    const job: IncomingMessageJob = {
      messageSid,
      phone,
      organizationId: member.organizationId,
      kind,
      text: kind === 'text' ? String(body.Body || '').slice(0, 2000) : undefined,
      mediaUrl: kind === 'audio' || kind === 'image' ? mediaUrl : undefined,
      mediaType: mediaType || undefined,
    };

    // 3. Stored first (duplicates are detected there), then queued. A thrown error becomes a 500.
    await enqueue(job);

    console.log(`📩 received ${kind} message ${messageSid} from ${maskPhone(phone)}`);
    res.type('text/xml').send(EMPTY_TWIML);
  });

  return router;
}
