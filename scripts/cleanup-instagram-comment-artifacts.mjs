import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

// One-time, idempotent cleanup for the previously observed counter-only rows
// and comment permalink mistakenly stored as a top-level Instagram post.
const prisma = new PrismaClient();

try {
  const result = await prisma.$transaction(async (tx) => {
    const numericComments = await tx.$executeRawUnsafe(`
      DELETE FROM "CommentRecord" AS comment
      USING "DiscoveredContent" AS content
      WHERE comment."contentId" = content.id
        AND content.platform = 'INSTAGRAM'
        AND btrim(comment.text) ~* '^[0-9][0-9,.]*[[:space:]]*[KMB]?$'
    `);
    const invalidPosts = await tx.$executeRawUnsafe(`
      DELETE FROM "DiscoveredContent"
      WHERE platform = 'INSTAGRAM'
        AND "postUrl" ~* '^https?://(www[.])?instagram[.]com/(p|reel)/[^/]+/c/[^/]+/?([?].*)?$'
    `);
    return { numericComments, invalidPosts };
  });
  console.log(JSON.stringify(result));
} finally {
  await prisma.$disconnect();
}
