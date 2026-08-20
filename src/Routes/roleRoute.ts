import { Router } from 'express';
import { getAllRoles, getRoleById, selectRole } from '../Controller/roleController';
import { verifyAccessToken } from '../middlewares/authMiddleware';

const router = Router();

router.get('/roles', getAllRoles);
router.get('/roles/:id', getRoleById);
router.post('/selectRole', verifyAccessToken, selectRole);


export default router;