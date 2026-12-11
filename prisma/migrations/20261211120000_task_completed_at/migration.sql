ALTER TABLE "tasks" ADD COLUMN "completedAt" TIMESTAMP(3);

-- Tarefas já em coluna de conclusão recebem a última data em que uma Activity
-- registra entrada nessa coluna; sem esse registro, usa-se a última Activity da
-- tarefa e, por fim, tasks.updatedAt. Tarefas fora de conclusão permanecem NULL.
UPDATE "tasks" AS task
SET "completedAt" = COALESCE(
  (
    SELECT activity."createdAt"
    FROM "activities" AS activity
    WHERE activity."taskId" = task."id"
      AND activity."action" = 'moved_task'
      AND activity."details"->>'targetColumnId' = task."columnId"
      AND activity."details"->>'sourceColumnId' <> activity."details"->>'targetColumnId'
    ORDER BY activity."createdAt" DESC, activity."id" DESC
    LIMIT 1
  ),
  (
    SELECT activity."createdAt"
    FROM "activities" AS activity
    WHERE activity."taskId" = task."id"
    ORDER BY activity."createdAt" DESC, activity."id" DESC
    LIMIT 1
  ),
  task."updatedAt"
)
FROM "columns" AS col
WHERE col."id" = task."columnId"
  AND col."isDoneColumn" = true;
