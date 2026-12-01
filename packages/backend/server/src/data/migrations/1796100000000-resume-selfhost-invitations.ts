import type { PrismaClient } from '@prisma/client';

export class ResumeSelfhostInvitations1796100000000 {
  static async up(db: PrismaClient) {
    if (!env.selfhosted) return;
    await db.$executeRaw`
      UPDATE workspace_invitations
      SET status = CASE WHEN kind = 'link' THEN 'waiting_review' ELSE 'pending' END,
          updated_at = clock_timestamp()
      WHERE status = 'waiting_seat'
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
    `;
  }

  static async down(_db: PrismaClient) {}
}
