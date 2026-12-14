import ConnectionPanel, { LocalPreview } from './connection-panel';
import { getChatGPTUser } from './chatgpt-auth';

declare const __OPTIEVE_LOCAL_PREVIEW__: boolean;
export const dynamic = 'force-dynamic';

export default async function Home() {
  if (__OPTIEVE_LOCAL_PREVIEW__) {
    const user = await getChatGPTUser();
    return <LocalPreview signedIn={!!user} />;
  }
  return <ConnectionPanel />;
}
