CREATE TYPE "CommentBodyFormat" AS ENUM ('MARKDOWN', 'HTML');
CREATE TYPE "FollowUpBodyFormat" AS ENUM ('HTML');

ALTER TABLE "comments"
  ADD COLUMN "bodyFormat" "CommentBodyFormat" NOT NULL DEFAULT 'MARKDOWN',
  ADD COLUMN "editedAt" TIMESTAMP(3),
  ADD COLUMN "originColumnId" TEXT,
  ADD COLUMN "originColumnName" TEXT;

ALTER TABLE "time_entries"
  ADD COLUMN "columnId" TEXT,
  ADD COLUMN "columnName" TEXT;
CREATE INDEX "time_entries_columnId_idx" ON "time_entries"("columnId");

CREATE TABLE "task_follow_ups" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "originColumnId" TEXT,
  "originColumnName" TEXT,
  "title" TEXT NOT NULL,
  "body" TEXT,
  "bodyFormat" "FollowUpBodyFormat" NOT NULL DEFAULT 'HTML',
  "dueAt" TIMESTAMP(3) NOT NULL,
  "assigneeId" TEXT NOT NULL,
  "assigneeName" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdByName" TEXT NOT NULL,
  "completedAt" TIMESTAMP(3),
  "completedById" TEXT,
  "completedByName" TEXT,
  "deletedAt" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "task_follow_ups_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "task_follow_ups_taskId_deletedAt_completedAt_dueAt_idx" ON "task_follow_ups"("taskId", "deletedAt", "completedAt", "dueAt");
CREATE INDEX "task_follow_ups_assigneeId_deletedAt_completedAt_dueAt_idx" ON "task_follow_ups"("assigneeId", "deletedAt", "completedAt", "dueAt");
CREATE INDEX "task_follow_ups_workspaceId_dueAt_id_idx" ON "task_follow_ups"("workspaceId", "dueAt", "id");
ALTER TABLE "task_follow_ups" ADD CONSTRAINT "task_follow_ups_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_follow_ups" ADD CONSTRAINT "task_follow_ups_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "attachments" ADD COLUMN "followUpId" TEXT, ADD COLUMN "isInternal" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "attachments_followUpId_idx" ON "attachments"("followUpId");
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_followUpId_fkey" FOREIGN KEY ("followUpId") REFERENCES "task_follow_ups"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_single_internal_owner_check" CHECK ("commentId" IS NULL OR "followUpId" IS NULL);
