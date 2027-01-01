const axios=require('axios');

const baseUrl=String(process.env.PUBLIC_BACKEND_URL||process.env.RENDER_EXTERNAL_URL||'').trim().replace(/\/+$/,'');
const secret=String(process.env.CRON_SECRET||'').trim();

if(!baseUrl)throw new Error('PUBLIC_BACKEND_URL or RENDER_EXTERNAL_URL is required');
if(secret.length<32)throw new Error('CRON_SECRET must be at least 32 characters');

axios.get(`${baseUrl}/api/notification-settings/run-daily`,{
 headers:{authorization:`Bearer ${secret}`},
 timeout:120000,
 validateStatus:status=>status>=200&&status<300
}).then(response=>{
 console.log('[notification cron] Daily document notification run completed',response.data?.daily||response.data);
}).catch(error=>{
 console.error('[notification cron] Daily document notification run failed',error.response?.data||error.message);
 process.exitCode=1;
});
