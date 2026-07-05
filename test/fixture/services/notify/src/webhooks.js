import { Router } from 'express';
const router = Router();
router.post('/gumroad', handleGumroad);
function handleGumroad(req, res) { res.sendStatus(200); }
export default router;
