import { Router } from 'express';
import { selectRole } from '../Controller/roleController';

const router = Router();

router.post('/selectRole', selectRole);


export default router;