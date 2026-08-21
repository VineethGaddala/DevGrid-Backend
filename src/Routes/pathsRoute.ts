import { Router } from 'express';
import { getAllPaths, getPathById, getPathByTitle } from '../Controller/admin/pathAdminController';

const router = Router();
router.get('/', getAllPaths);
router.get('/:id', getPathById);
router.get('/title/:title', getPathByTitle);

export default router;