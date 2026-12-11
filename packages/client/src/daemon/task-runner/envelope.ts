// `TaskRunner` inbound wire envelope routing (see ./support.ts for how a member module runs).
import type { Envelope } from '@byok-sdk/protocol';
import type { TaskRunner } from '../task-runner.js';
import { OfferAdmissionTiming } from './offer-admission-timing.js';
import { trackOffer } from './support.js';

export async function handleEnvelope(this: TaskRunner, envelope: Envelope): Promise<void> {
  switch (envelope.type) {
    case 'task.offer': {
      const admission = new OfferAdmissionTiming();
      // The receiver half of the gates: checked on the wire payload, before
      // a sealed offer is opened. #654: a sealed offer that cannot be opened
      // is declined, not dropped, so the task does not wait for a timeout.
      if (this['declineOfferMissingCapabilities'](envelope, admission)) return;
      await trackOffer(this, envelope.payload.sealing === undefined
        ? this['handleOffer'](envelope.task_id, envelope.payload, admission)
        : this['handleSealedOffer'](envelope, admission));
      return;
    }
    case 'task.cancel':
      await this['handleCancel'](envelope.task_id, envelope.payload.reason);
      return;
    case 'task.steer': {
      const taskId = envelope.task_id;
      if (envelope.payload.sealed !== undefined) {
        // #654: a sealed steer that cannot be opened is dropped.
        if (this['deps'].sealedTasks === undefined) {
          console.error(
            `[byok/client] inbound sealed task.steer for task ${taskId} rejected: this daemon does not open sealed task input — acked without retry; this envelope should have been gated server-side`,
          );
          return;
        }
        // A steer for a task that is not active is refused unopened: the
        // refusal names the steer by id and carries no content.
        if (!this['tasks'].has(taskId)) {
          await this['refuseSteer'](taskId, envelope.id, 'task_not_active');
          return;
        }
        await this['deps'].sealedTasks.applySteer(envelope, (text, images) => this['handleSteer'](taskId, envelope.id, text, images));
        return;
      }
      // #654 §6.2: a task that seals its input takes no plaintext steer.
      if (this['deps'].sealedTasks?.sealsInput(taskId)) {
        console.error(`[byok/client] plaintext task.steer for task ${taskId} dropped: the task seals its input`);
        return;
      }
      await this['handleSteer'](taskId, envelope.id, envelope.payload.text, envelope.payload.images);
      return;
    }
    case 'task.approve':
      await this['handleApprove'](envelope.task_id, envelope.payload.approvalId);
      return;
    case 'task.reject':
      await this['handleReject'](envelope.task_id, envelope.payload.reason, envelope.payload.approvalId);
      return;
    case 'agent.message.disposition':
      await this['handleAgentMessageDisposition'](envelope.task_id, envelope.payload);
      return;
    default:
      return; // conn.* and daemon->server-only types are handled elsewhere / not applicable
  }
}
