const express = require('express');
const request = require('supertest');

// POST /api/contact/submit and /volunteer need no sign-in, and each sent a
// "confirmation" from the ACS address to whatever address the caller typed, with
// the caller's name and subject at the top: anyone could make ACS mail their own
// text and links to a stranger. The confirmation now says only what ACS wrote; the
// ACS inbox still gets everything the caller sent.

const emailService = require('../services/emailService');
const contactRoutes = require('../routes/contact');

const sent = [];
emailService.transporter = {
  sendMail: async (mail) => {
    sent.push(mail);
    return { messageId: 'stub' };
  },
};

const INBOX = 'enquiries@acs.invalid';
const STRANGER = 'stranger@example.invalid';
const LURE = 'customer, sign in at http://evil.invalid/login';
const SUBJECT_LURE = 'URGENT verify http://evil.invalid/verify';

const app = express();
app.use(express.json());
app.use('/api/contact', contactRoutes);

beforeEach(() => {
  sent.length = 0;
  process.env.CONTACT_EMAIL = INBOX;
});

const mailTo = (address) => sent.filter((mail) => mail.to === address);
const everything = (mail) => JSON.stringify(mail);

test('the contact form confirmation carries nothing the caller wrote', async () => {
  const res = await request(app).post('/api/contact/submit').send({
    name: LURE, email: STRANGER, phone: '0400 000 000', subject: SUBJECT_LURE, message: 'ten chars or more',
  });

  expect(res.status).toBe(200);
  for (const mail of mailTo(STRANGER)) {
    expect(everything(mail)).not.toContain('evil.invalid');
  }
  const [inbox] = mailTo(INBOX);
  expect(inbox.text).toContain(LURE);
  expect(inbox.text).toContain(SUBJECT_LURE);
});

test('the volunteer form confirmation carries nothing the caller wrote', async () => {
  const res = await request(app).post('/api/contact/volunteer').send({
    name: LURE, email: STRANGER, phone: '0400 000 000', availability: 'weekends', interests: 'foodbank',
    motivation: 'twenty characters or more of motivation',
  });

  expect(res.status).toBe(200);
  for (const mail of mailTo(STRANGER)) {
    expect(everything(mail)).not.toContain('evil.invalid');
  }
  expect(mailTo(INBOX)[0].text).toContain(LURE);
});
