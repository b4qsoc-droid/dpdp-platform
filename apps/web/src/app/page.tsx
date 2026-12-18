import { redirect } from 'next/navigation';
import { getMe, homePath } from '@/lib/session';

/** Nothing to see here: send the visitor where they belong. */
export default async function Home() {
  const me = await getMe();
  if (!me) redirect('/sign-in');
  redirect(await homePath(me));
}
