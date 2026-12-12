import { z } from 'zod';
import { GRAPH_ORIGIN, graphReply, graphUrl } from './graph.ts';
import type { MicrosoftConnection } from './service.ts';

const draft = z.object({ id: z.string().min(1), webLink: z.string().min(1).optional() });
const zonedTime = z.object({ dateTime: z.string(), timeZone: z.string() });
const event = z.object({
  id: z.string().min(1), subject: z.string(), start: zonedTime, end: zonedTime, isAllDay: z.boolean(),
});
const calendarPage = z.object({ value: z.array(event), '@odata.nextLink': z.string().optional() });
const datetime = z.iso.datetime({ offset: true });
const agendaRange = z.object({ from: datetime, to: datetime }).refine(range => Date.parse(range.from) < Date.parse(range.to));
type AgendaEvent = z.infer<typeof event>;

export class Outlook {
  constructor(private readonly microsoft: MicrosoftConnection, private readonly origin = GRAPH_ORIGIN) {}

  async createDraft({ subject, bodyHtml, to }: { subject: string; bodyHtml: string; to?: readonly string[] }): Promise<{ id: string; webLink?: string }> {
    return this.microsoft.use('outlook', async access => graphReply(
      await access.request(graphUrl('/me/messages', this.origin), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject, body: { contentType: 'HTML', content: bodyHtml },
          toRecipients: to?.map(address => ({ emailAddress: { address } })),
        }),
      }), draft,
    ));
  }

  async agenda(range: { from: string; to: string }): Promise<AgendaEvent[]> {
    const { from, to } = agendaRange.parse(range);
    const calendar = graphUrl('/me/calendarView', this.origin);
    calendar.search = new URLSearchParams({
      startDateTime: from, endDateTime: to, $select: 'id,subject,start,end,isAllDay',
    }).toString();

    return this.microsoft.use('outlook', async access => {
      const events: AgendaEvent[] = [];
      let next: URL | undefined = calendar;
      while (next) {
        const page: z.infer<typeof calendarPage> = await graphReply(await access.request(next), calendarPage);
        events.push(...page.value);
        next = page['@odata.nextLink'] ? new URL(page['@odata.nextLink']) : undefined;
        if (next && (next.origin !== calendar.origin || next.pathname !== calendar.pathname || next.username || next.password)) {
          throw new Error('Microsoft Graph returned an invalid calendar page link');
        }
      }
      return events;
    });
  }
}
