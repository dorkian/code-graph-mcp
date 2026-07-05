import express from 'express';
import webhookRouter from './webhooks';
const app = express();
app.use('/hooks', webhookRouter);
app.get('/health', healthCheck);
function healthCheck(req, res) { res.json({ ok: true }); }
app.listen(3001);
