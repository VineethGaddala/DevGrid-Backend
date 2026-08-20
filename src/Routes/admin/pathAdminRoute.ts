import { Router } from 'express';
import {
  createPath,
  deletePath,
  getAllPaths,
  getPathById,
  getPathByTitle,
  updatePath,
} from '../../Controller/admin/pathAdminController';

const router = Router();

router.get('/', getAllPaths);
router.get('/:id', getPathById);
router.get('/title/:title', getPathByTitle);
router.post('/', createPath);
router.put('/:id', updatePath);
router.delete('/:id', deletePath);

export default router;
