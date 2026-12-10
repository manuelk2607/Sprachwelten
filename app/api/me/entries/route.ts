import {account,respond,safe} from '@/lib/http';
import {ownEntries} from '@/db/community-repository';
import {publicEntry} from '@/lib/content-public';
export const GET = (request: Request) => safe(async () => {
  const user = await account(request);
  const params = new URL(request.url).searchParams;
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0));
  const query = (params.get('q') ?? '').trim().slice(0, 200);
  const area = params.get('area');
  const data = await ownEntries(user.id, offset, query, area === 'learn' || area === 'all' ? area : 'play');
  return respond({ ...data, entries: data.entries.map(publicEntry) });
});
