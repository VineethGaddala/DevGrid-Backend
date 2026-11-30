import { Router } from 'express';
import {
  createPath,
  deletePath,
  getAllPaths,
  getPathById,
  getPathByTitle,
  listSharedNodes,
  updatePath,
} from '../../Controller/admin/pathAdminController';
import { listPathAssessments, putTranscript } from '../../Controller/admin/assessmentAdminController';
import { getPathProjects, syncPathProjects } from '../../Controller/admin/projectAdminController';

const router = Router();

router.get('/', getAllPaths);
router.get('/learning-nodes', listSharedNodes);
router.get('/title/:title', getPathByTitle);
router.get('/:pathId/assessments', listPathAssessments);
router.put('/:pathId/nodes/:nodeId/resources/:resourceId/transcript', putTranscript);
router.get('/:pathId/projects', getPathProjects);
router.put('/:pathId/projects', syncPathProjects);
router.get('/:id', getPathById);
router.post('/', createPath);
router.put('/:id', updatePath);
router.delete('/:id', deletePath);

export default router;
