CREATE TABLE "project_user_preferences" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "collapsedColumnIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_user_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_user_preferences_projectId_userId_key" ON "project_user_preferences"("projectId", "userId");

ALTER TABLE "project_user_preferences" ADD CONSTRAINT "project_user_preferences_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
