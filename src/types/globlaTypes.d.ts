import { JwtPayload } from 'jsonwebtoken';
import { AccessTokenPayload } from '../utils/tokenUtils';

export declare global {
    namespace Express {
        interface Request {
            user?: AccessTokenPayload & JwtPayload;
        }
    }
}