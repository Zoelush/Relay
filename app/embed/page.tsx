import { env } from 'cloudflare:workers';
import { notFound } from 'next/navigation';
import Messenger from '@/components/relay/messenger';
export const dynamic='force-dynamic';
/** The first version's messenger, only where its D1 store still is (hosting H1). */
export default function Page(){if(!env.DB)notFound();return <div className="embed-page"><Messenger embedded/></div>;}
