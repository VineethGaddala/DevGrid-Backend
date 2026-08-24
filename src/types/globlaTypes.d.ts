import { JwtPayload } from 'jsonwebtoken';
import type { AccessTokenPayload } from './auth';

export declare global {
    namespace Express {
        interface Request {
            user?: AccessTokenPayload & JwtPayload;
        }
    }
}
