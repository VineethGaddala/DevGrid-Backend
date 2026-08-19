import { Router } from 'express';
import {
  createRole,
  deleteRole,
  getAllRoles,
  getRoleById,
  updateRole,
} from '../../Controller/admin/roleAdminController';
 
const router = Router();


// GET /api/admin/roles - Get all roles
router.get('/', getAllRoles);
router.get('/:id', getRoleById);

// POST /api/admin/roles - Create a new role
router.post('/', createRole);

router.put('/:id', updateRole);
router.delete('/:id', deleteRole);

export default router;
