import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export const SYSTEM_PERMISSIONS = [
  { code: 'platform:read', description: 'View platform connections and status', module: 'platforms' },
  { code: 'platform:manage', description: 'Configure and disconnect platform API credentials', module: 'platforms' },
  { code: 'task:read', description: 'View monitoring tasks and job history', module: 'tasks' },
  { code: 'task:write', description: 'Create, edit, pause, resume, and trigger monitoring tasks', module: 'tasks' },
  { code: 'content:read', description: 'Search and inspect discovered content', module: 'discovery' },
  { code: 'lead:read', description: 'View human-reviewed public comment lead signals', module: 'leads' },
  { code: 'lead:review', description: 'Qualify, dismiss, or link lead signals to campaigns', module: 'leads' },
  { code: 'ai:run', description: 'Trigger AI analysis and inspect AI insights', module: 'ai' },
  { code: 'review:read', description: 'View human review queue items', module: 'review' },
  { code: 'review:decide', description: 'Approve, reject, flag, assign, and resolve review items', module: 'review' },
  { code: 'campaign:read', description: 'View awareness campaigns and consent stats', module: 'campaigns' },
  { code: 'campaign:write', description: 'Create and publish awareness campaigns', module: 'campaigns' },
  { code: 'analytics:read', description: 'View aggregate analytics and export CSV reports', module: 'analytics' },
  { code: 'org:manage', description: 'Manage organisation settings, AI providers, and retention policies', module: 'settings' },
  { code: 'privacy:manage', description: 'Process consent withdrawal and data deletion requests', module: 'privacy' },
] as const;

export const SYSTEM_ROLES: Record<string, { description: string; permissions: string[] }> = {
  ADMIN: {
    description: 'Full organisation administrator with governance and connector access',
    permissions: SYSTEM_PERMISSIONS.map((p) => p.code),
  },
  MODERATOR: {
    description: 'Trained human reviewer and campaign coordinator',
    permissions: [
      'platform:read',
      'task:read',
      'content:read',
      'lead:read',
      'lead:review',
      'ai:run',
      'review:read',
      'review:decide',
      'campaign:read',
      'campaign:write',
      'analytics:read',
    ],
  },
  ANALYST: {
    description: 'Read-only intelligence and aggregate analytics specialist',
    permissions: [
      'platform:read',
      'task:read',
      'content:read',
      'review:read',
      'campaign:read',
      'analytics:read',
    ],
  },
};

export async function seedRbacMetadata() {
  for (const perm of SYSTEM_PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: perm.code },
      update: { description: perm.description, module: perm.module },
      create: perm,
    });
  }

  const allPerms = await prisma.permission.findMany();
  const permByCode = new Map(allPerms.map((p) => [p.code, p.id]));

  for (const [roleName, def] of Object.entries(SYSTEM_ROLES)) {
    const existing = await prisma.role.findFirst({
      where: { organisationId: null, name: roleName },
    });

    const role = existing
      ? await prisma.role.update({
          where: { id: existing.id },
          data: { description: def.description, isSystem: true },
        })
      : await prisma.role.create({
          data: {
            organisationId: null,
            name: roleName,
            description: def.description,
            isSystem: true,
          },
        });

    for (const code of def.permissions) {
      const permissionId = permByCode.get(code);
      if (!permissionId) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
  }
}

if (require.main === module) {
  seedRbacMetadata()
    .then(async () => {
      console.log('Seeded system RBAC roles and permissions.');
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
