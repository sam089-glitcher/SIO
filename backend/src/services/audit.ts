import { Prisma } from '@prisma/client';
import { hashIpAddress } from '@sio/shared';
import { prisma } from '../db/prisma';

export async function recordAuditLog(params: {
  organisationId: string;
  userId?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  details?: Record<string, unknown>;
  ip?: string;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        organisationId: params.organisationId,
        userId: params.userId,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        details: params.details ? (params.details as Prisma.InputJsonValue) : undefined,
        ipHash: params.ip ? hashIpAddress(params.ip) : undefined,
      },
    });
  } catch {
    // Audit log persistence should never crash the primary request if secondary telemetry fails,
    // though in production PostgreSQL outages will be surfaced by the primary query.
  }
}

export async function createNotification(params: {
  organisationId: string;
  userId?: string;
  title: string;
  message: string;
  severity?: 'info' | 'warning' | 'safety_alert' | 'error';
  linkUrl?: string;
}) {
  return prisma.notification.create({
    data: {
      organisationId: params.organisationId,
      userId: params.userId,
      title: params.title,
      message: params.message,
      severity: params.severity || 'info',
      linkUrl: params.linkUrl,
    },
  });
}
