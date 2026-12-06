import { Prisma, ReviewPriority, ReviewStatus } from '@prisma/client';
import { Router } from 'express';
import { ReviewActionSchema } from '@sio/shared';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { recordAuditLog } from '../services/audit';

export const reviewsRouter = Router();

reviewsRouter.get(
  '/',
  authenticate,
  requirePermission('review:read'),
  asyncHandler(async (req, res) => {
    const where: Prisma.ReviewQueueWhereInput = {
      organisationId: req.auth!.organisationId,
    };

    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      where.status = req.query.status.toUpperCase() as ReviewStatus;
    }
    if (typeof req.query.priority === 'string' && req.query.priority !== 'ALL') {
      where.priority = req.query.priority.toUpperCase() as ReviewPriority;
    }
    if (req.query.safetyOnly === 'true') {
      where.safetyEscalation = true;
    }

    const items = await prisma.reviewQueue.findMany({
      where,
      include: {
        assignedTo: { select: { id: true, fullName: true, email: true } },
        content: {
          include: {
            metadata: true,
            aiAnalysis: { include: { primaryTopic: true } },
          },
        },
        decisions: {
          include: { reviewer: { select: { id: true, fullName: true, email: true } } },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: [{ safetyEscalation: 'desc' }, { createdAt: 'desc' }],
    });

    return res.json({ reviews: items });
  })
);

async function applyReviewDecision(
  reviewId: string,
  organisationId: string,
  reviewerId: string,
  targetStatus: ReviewStatus,
  body: ReturnType<typeof ReviewActionSchema.parse>,
  ip?: string
) {
  const existing = await prisma.reviewQueue.findFirst({
    where: { id: reviewId, organisationId },
  });
  if (!existing) {
    throw new AppError('Review queue item not found.', 404, 'NOT_FOUND');
  }

  if (body.assignedToId) {
    const assignee = await prisma.user.findFirst({
      where: { id: body.assignedToId, organisationId, isActive: true, deletedAt: null },
    });
    if (!assignee) {
      throw new AppError('Assigned reviewer does not belong to this organisation.', 400, 'INVALID_ASSIGNEE');
    }
  }

  const resolvedAt =
    targetStatus === 'RESOLVED' || targetStatus === 'APPROVED' || targetStatus === 'REJECTED'
      ? new Date()
      : existing.resolvedAt;

  const updated = await prisma.$transaction(async (tx) => {
    const item = await tx.reviewQueue.update({
      where: { id: existing.id },
      data: {
        status: targetStatus,
        internalNotes: body.notes !== undefined ? body.notes : existing.internalNotes,
        assignedToId:
          body.assignedToId !== undefined ? body.assignedToId : existing.assignedToId,
        educationalSuggestion:
          body.educationalSuggestion !== undefined
            ? body.educationalSuggestion
            : existing.educationalSuggestion,
        safetyEscalation: body.escalateSafety ? true : existing.safetyEscalation,
        priority: body.escalateSafety ? 'URGENT_SAFETY' : existing.priority,
        resolvedAt,
      },
    });

    await tx.reviewDecision.create({
      data: {
        reviewQueueId: existing.id,
        reviewerId,
        action: targetStatus,
        notes: body.notes,
      },
    });

    return item;
  });

  await recordAuditLog({
    organisationId,
    userId: reviewerId,
    action: `REVIEW_${targetStatus}`,
    resourceType: 'ReviewQueue',
    resourceId: existing.id,
    details: { notes: body.notes, safetyEscalation: updated.safetyEscalation },
    ip,
  });

  return updated;
}

reviewsRouter.post(
  '/:id/approve',
  authenticate,
  requirePermission('review:decide'),
  asyncHandler(async (req, res) => {
    const body = ReviewActionSchema.parse(sanitizeDeep(req.body || {}));
    const review = await applyReviewDecision(
      String(req.params.id),
      req.auth!.organisationId,
      req.auth!.userId,
      'APPROVED',
      body,
      req.ip
    );
    return res.json({ review });
  })
);

reviewsRouter.post(
  '/:id/reject',
  authenticate,
  requirePermission('review:decide'),
  asyncHandler(async (req, res) => {
    const body = ReviewActionSchema.parse(sanitizeDeep(req.body || {}));
    const review = await applyReviewDecision(
      String(req.params.id),
      req.auth!.organisationId,
      req.auth!.userId,
      'REJECTED',
      body,
      req.ip
    );
    return res.json({ review });
  })
);

reviewsRouter.post(
  '/:id/flag',
  authenticate,
  requirePermission('review:decide'),
  asyncHandler(async (req, res) => {
    const body = ReviewActionSchema.parse(sanitizeDeep(req.body || {}));
    const targetStatus: ReviewStatus = body.escalateSafety ? 'ESCALATED' : 'FLAGGED';
    const review = await applyReviewDecision(
      String(req.params.id),
      req.auth!.organisationId,
      req.auth!.userId,
      targetStatus,
      body,
      req.ip
    );
    return res.json({ review });
  })
);

reviewsRouter.post(
  '/:id/assign',
  authenticate,
  requirePermission('review:decide'),
  asyncHandler(async (req, res) => {
    const body = ReviewActionSchema.parse(sanitizeDeep(req.body || {}));
    const review = await applyReviewDecision(
      String(req.params.id),
      req.auth!.organisationId,
      req.auth!.userId,
      'IN_REVIEW',
      body,
      req.ip
    );
    return res.json({ review });
  })
);

reviewsRouter.post(
  '/:id/resolve',
  authenticate,
  requirePermission('review:decide'),
  asyncHandler(async (req, res) => {
    const body = ReviewActionSchema.parse(sanitizeDeep(req.body || {}));
    const review = await applyReviewDecision(
      String(req.params.id),
      req.auth!.organisationId,
      req.auth!.userId,
      'RESOLVED',
      body,
      req.ip
    );
    return res.json({ review });
  })
);
