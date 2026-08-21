import { Router } from 'express';
import { getAllRoles, getRoleById, selectRole } from '../Controller/roleController';
import { verifyAccessToken } from '../middlewares/authMiddleware';

const router = Router();

router.get('/', verifyAccessToken, getAllRoles);
router.get('/:id', verifyAccessToken, getRoleById);
router.post('/selectRole', verifyAccessToken, selectRole);


export default router;