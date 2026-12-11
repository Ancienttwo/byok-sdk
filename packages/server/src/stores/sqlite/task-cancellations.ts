import type {
  TaskAbandonRequest,
  TaskAttempt,
  TaskCancellationMutation,
  TaskCancellationRequest,
  TaskCancellationStore,
} from '@byok-sdk/cloud';
import type { Clock, TenantId } from '@byok-sdk/core';
import type { SqliteCoordinator } from './coordinator.js';
import { appendMailbox, mailboxMessage, type MailboxQuota, type MailboxRow } from './mailbox.js';
import { readTask } from './task-attempts.js';
import { abandonTask } from './task-retirement.js';

export class SqliteTaskCancellationStore implements TaskCancellationStore {
  constructor(
    private readonly coordinator: SqliteCoordinator,
    private readonly clock: Clock,
    private readonly quota: MailboxQuota,
  ) {}

  request(tenant: TenantId, input: TaskCancellationRequest): Promise<TaskCancellationMutation | undefined> {
    return this.coordinator.transaction(async (db) => {
      const existing = readTask(db, tenant, input.taskId);
      if (existing === undefined) return undefined;
      if (
        existing.cancellation === undefined &&
        ['complete', 'failed', 'cancelled'].includes(existing.status)
      ) return { attempt: existing };

      const existingMessageId = (db.prepare(
        `SELECT cancellation_message_id FROM task_attempt WHERE tenant_id = ? AND task_id = ?`,
      ).get(tenant, input.taskId) as { cancellation_message_id: string | null }).cancellation_message_id;
      if (existingMessageId !== null) {
        const row = db.prepare(
          `SELECT * FROM mailbox_message WHERE tenant_id = ? AND device_id = ? AND message_id = ?`,
        ).get(tenant, existing.deviceId, existingMessageId) as MailboxRow | undefined;
        // Only retention deletes a row, and only once acked: a missing row was delivered.
        return row === undefined ? { attempt: existing } : { attempt: existing, message: mailboxMessage(row) };
      }
      if (input.ifUnclaimed === true && existing.ownerDeviceId !== undefined) return { attempt: existing };

      const message = await appendMailbox(db, this.clock, this.quota, tenant, {
        deviceId: existing.deviceId,
        messageId: input.proposedMessageId,
        materialize: (seq) => input.materialize(seq, input.proposedMessageId),
        admission: 'cancellation',
      });
      const requestedAt = this.clock.now().toISOString();
      db.prepare(
        `UPDATE task_attempt SET
           status = CASE WHEN owner_device_id IS NULL THEN 'cancelled' ELSE 'cancel_requested' END,
           terminal_at = CASE WHEN owner_device_id IS NULL THEN COALESCE(terminal_at, ?) ELSE terminal_at END,
           archive_after = CASE WHEN owner_device_id IS NULL THEN COALESCE(archive_after, ?) ELSE archive_after END,
           cancellation_requested_at = ?, cancellation_reason = ?, cancellation_message_id = ?, updated_at = ?
         WHERE tenant_id = ? AND task_id = ?`,
      ).run(requestedAt, requestedAt, requestedAt, input.reason ?? null, input.proposedMessageId, requestedAt, tenant, input.taskId);
      return { attempt: readTask(db, tenant, input.taskId)!, message };
    });
  }

  abandon(tenant: TenantId, input: TaskAbandonRequest): Promise<TaskAttempt | undefined> {
    return this.coordinator.transaction((db) => {
      const existing = readTask(db, tenant, input.taskId);
      if (existing === undefined || ['complete', 'failed', 'cancelled'].includes(existing.status)) return existing;
      abandonTask(db, tenant, existing, input.cause, this.clock.now().toISOString());
      return readTask(db, tenant, input.taskId)!;
    });
  }
}
