import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { AGENT_REACH_CAPABILITY_MATRIX, LoginSchema, RegisterSchema } from '@sio/shared';
import { prisma } from '../db/prisma';
import { authenticate, signAuthToken } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { recordAuditLog } from '../services/audit';

export const authRouter = Router();

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'org'
  );
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const body = RegisterSchema.parse(sanitizeDeep(req.body));
    const existing = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
    if (existing) {
      throw new AppError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
    }

    const adminRole = await prisma.role.findFirst({
      where: { organisationId: null, name: 'ADMIN' },
      include: { permissions: { include: { permission: true } } },
    });
    if (!adminRole) {
      throw new AppError(
        'System RBAC metadata is not initialised. Run database seed first.',
        500,
        'RBAC_NOT_INITIALISED'
      );
    }

    const passwordHash = await bcrypt.hash(body.password, 12);
    const baseSlug = slugify(body.organisationName);
    const uniqueSlug = `${baseSlug}-${Math.random().toString(36).slice(2, 7)}`;

    const result = await prisma.$transaction(async (tx) => {
      const organisation = await tx.organisation.create({
        data: {
          name: body.organisationName,
          slug: uniqueSlug,
          defaultNiche: 'Public awareness and community intelligence',
        },
      });

      const user = await tx.user.create({
        data: {
          organisationId: organisation.id,
          roleId: adminRole.id,
          email: body.email.toLowerCase(),
          passwordHash,
          fullName: body.fullName,
          lastLoginAt: new Date(),
        },
      });

      // Pre-create Agent Reach PlatformConnection records in DISCONNECTED state
      await tx.platformConnection.createMany({
        data: (
          [
            ['INSTAGRAM', AGENT_REACH_CAPABILITY_MATRIX.INSTAGRAM],
            ['REDDIT', AGENT_REACH_CAPABILITY_MATRIX.REDDIT],
            ['LINKEDIN', AGENT_REACH_CAPABILITY_MATRIX.LINKEDIN],
            ['X', AGENT_REACH_CAPABILITY_MATRIX.X],
          ] as const
        ).map(([platform, spec]) => ({
          organisationId: organisation.id,
          platform,
          status: 'DISCONNECTED',
          accessMode: 'agent_reach',
          loginStatus: 'DISCONNECTED',
          sessionStatus: 'NONE',
          collectionVerified: false,
          collectionStatus: 'NOT_VERIFIED',
          capabilityStatus:
            spec.level === 'experimental' ? 'EXPERIMENTAL' : 'AUTHENTICATION_REQUIRED',
          officialWebsiteUrl: spec.officialUrl,
          permissions: [],
        })),
      });

      return { organisation, user };
    });

    const token = signAuthToken({
      sub: result.user.id,
      orgId: result.organisation.id,
      email: result.user.email,
    });

    await recordAuditLog({
      organisationId: result.organisation.id,
      userId: result.user.id,
      action: 'AUTH_REGISTER',
      resourceType: 'User',
      resourceId: result.user.id,
      ip: req.ip,
    });

    res.cookie('sio_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(201).json({
      token,
      user: {
        id: result.user.id,
        email: result.user.email,
        fullName: result.user.fullName,
        role: adminRole.name,
        permissions: adminRole.permissions.map((p) => p.permission.code),
      },
      organisation: {
        id: result.organisation.id,
        name: result.organisation.name,
        slug: result.organisation.slug,
      },
    });
  })
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = LoginSchema.parse(sanitizeDeep(req.body));
    const user = await prisma.user.findUnique({
      where: { email: body.email.toLowerCase() },
      include: {
        organisation: true,
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });

    if (!user || !user.isActive || user.deletedAt || user.organisation.deletedAt) {
      throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    const valid = await bcrypt.compare(body.password, user.passwordHash);
    if (!valid) {
      throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const token = signAuthToken({
      sub: user.id,
      orgId: user.organisationId,
      email: user.email,
    });

    await recordAuditLog({
      organisationId: user.organisationId,
      userId: user.id,
      action: 'AUTH_LOGIN',
      resourceType: 'User',
      resourceId: user.id,
      ip: req.ip,
    });

    res.cookie('sio_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role.name,
        permissions: user.role.permissions.map((p) => p.permission.code),
      },
      organisation: {
        id: user.organisation.id,
        name: user.organisation.name,
        slug: user.organisation.slug,
      },
    });
  })
);

authRouter.post('/logout', (_req, res) => {
  res.clearCookie('sio_token');
  return res.json({ ok: true, message: 'Logged out successfully.' });
});

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const org = await prisma.organisation.findUnique({
      where: { id: req.auth!.organisationId },
      select: {
        id: true,
        name: true,
        slug: true,
        defaultNiche: true,
        retentionDays: true,
        requireHumanApproval: true,
        aggregateSensitiveOnly: true,
        aiProvider: true,
        aiModel: true,
      },
    });
    return res.json({
      user: {
        id: req.auth!.userId,
        email: req.auth!.email,
        fullName: req.auth!.fullName,
        role: req.auth!.roleName,
        permissions: req.auth!.permissions,
      },
      organisation: org,
    });
  })
);
