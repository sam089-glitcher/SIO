import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { AppError } from './errorHandler';

export interface AuthContext {
  userId: string;
  organisationId: string;
  email: string;
  fullName: string;
  roleName: string;
  permissions: string[];
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export interface JwtPayload {
  sub: string;
  orgId: string;
  email: string;
}

export function signAuthToken(payload: JwtPayload): string {
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    const cookieToken = req.cookies?.sio_token as string | undefined;
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : cookieToken;

    if (!token) {
      throw new AppError('Authentication required.', 401, 'UNAUTHENTICATED');
    }

    let decoded: JwtPayload;
    try {
      decoded = jwt.verify(token, env.jwtSecret) as JwtPayload;
    } catch {
      throw new AppError('Invalid or expired authentication token.', 401, 'INVALID_TOKEN');
    }

    const user = await prisma.user.findFirst({
      where: {
        id: decoded.sub,
        organisationId: decoded.orgId,
        isActive: true,
        deletedAt: null,
        organisation: { deletedAt: null },
      },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
    });

    if (!user) {
      throw new AppError('User account is inactive or no longer exists.', 401, 'UNAUTHENTICATED');
    }

    req.auth = {
      userId: user.id,
      organisationId: user.organisationId,
      email: user.email,
      fullName: user.fullName,
      roleName: user.role.name,
      permissions: user.role.permissions.map((rp) => rp.permission.code),
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(...requiredPermissions: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      return next(new AppError('Authentication required.', 401, 'UNAUTHENTICATED'));
    }

    const hasAll = requiredPermissions.every((perm) => req.auth!.permissions.includes(perm));
    if (!hasAll) {
      return next(
        new AppError(
          `Insufficient permissions. Required: ${requiredPermissions.join(', ')}`,
          403,
          'FORBIDDEN'
        )
      );
    }

    return next();
  };
}
