import { Router } from 'express';
import { getAllPaths, getPathById, getPathByTitle } from '../Controller/admin/pathAdminController';

const router = Router();
router.get('/', getAllPaths);
router.get('/title/:title', getPathByTitle);
router.get('/:id', getPathById);

export default router;
