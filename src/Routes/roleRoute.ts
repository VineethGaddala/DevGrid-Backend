import { Router } from 'express';
import { selectRole } from '../Controller/roleController';
import { verifyAccessToken } from '../middlewares/authMiddleware';

const router = Router();

router.post('/selectRole', verifyAccessToken, selectRole);


export default router;