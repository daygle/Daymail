// Temporary: pictures of the real taskbar for a few mail states.
const { _electron } = require(process.env.PW || 'playwright-core');
const { execFileSync, spawn } = require('node:child_process');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const R=process.env.R||process.cwd(), OUT=process.env.OUT||'diag-out', WIN=process.platform==='win32';
const { makeMailStorage, startImapServer, startSmtpServer } = require(path.join(R,'test/helpers/local-mail-servers.cjs'));
fs.mkdirSync(OUT,{recursive:true});
const m=(s)=>({from:'"Doe, Jane" <jane@example.org>',to:'a@daymail.test',subject:s,date:new Date(),messageId:s,text:'Hello '+s});
const sleep=(t)=>new Promise(r=>setTimeout(r,t));
const shot=(n)=>{ if(!WIN) return; execFileSync('powershell',['-NoProfile','-Command',`Add-Type -A System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.resolve(OUT,n+'.png')}')`]); };
(async()=>{
 const imap=await startImapServer({user:'a@daymail.test',password:'p',storage:makeMailStorage({inbox:[m('One'),m('Two')],trash:[]})});
 const smtp=await startSmtpServer({user:'a@daymail.test',password:'p'});
 const ud=fs.mkdtempSync(path.join(os.tmpdir(),'ud-'));
 const exe=process.env.EXE||path.join(R,'node_modules/electron/dist/electron');
 const args=['--user-data-dir='+ud,...(process.env.EXE?[]:['--no-sandbox',R])];
 const app=await _electron.launch({executablePath:exe,args,env:{...process.env,VITE_DEV_SERVER_URL:''}});
 const w=await app.firstWindow(); w.setDefaultTimeout(15000);
 await w.evaluate(c=>window.daymail.account.save(c),{name:'a',email:'a@daymail.test',password:'p',imap:{host:'127.0.0.1',port:imap.port,secure:false},smtp:{host:'127.0.0.1',port:smtp.port,secure:false},caldav:{url:''},carddav:{url:''},allowSelfSigned:true});
 await w.evaluate(async()=>{const s=await window.daymail.settings.get();await window.daymail.settings.save({...s,mailCheckInterval:15,closeToTray:true})});
 await w.reload(); await w.getByText('One',{exact:true}).first().waitFor();
 await app.evaluate(({BrowserWindow})=>{const x=BrowserWindow.getAllWindows()[0];global.__log=[];for(const k of ['setTitle','setIcon','flashFrame','setOverlayIcon']){const o=x[k].bind(x);x[k]=(...a)=>{global.__log.push(k+':'+(typeof a[0]==='string'?a[0].split(/[\\/]/).pop():a[0]&&a[0].getSize?'image':a[0]));return o(...a)}}});
 const log=async(n)=>console.log(n,JSON.stringify(await app.evaluate(({BrowserWindow})=>{const l=global.__log;global.__log=[];const x=BrowserWindow.getAllWindows()[0];return {focused:x.isFocused(),visible:x.isVisible(),last:l.slice(-4)}})));
 if(WIN){ try{execFileSync('powershell',['-NoProfile','-Command',"Get-ChildItem 'HKCU:\\Control Panel\\NotifyIconSettings' | ForEach-Object { Set-ItemProperty $_.PSPath IsPromoted 1 }"])}catch(e){console.log('promote',e.message)} }
 const add=(s)=>imap.appendInbox(m(s));
 const title=(t)=>w.waitForFunction(()=>true).then(async()=>{for(let i=0;i<50;i++){const x=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getTitle());if(x===t)return;await sleep(500)}throw Error('title is not '+t)});
 await title('Daymail (2 unread)'); await sleep(2000); shot('1-unread'); await log('1 unread');
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].minimize()); await sleep(1000); shot('2-minimized');
 add('Three'); await title('Daymail (3 unread)'); await sleep(5000); shot('3-newmail'); await log('3 new mail, minimized');
 await app.evaluate(({BrowserWindow})=>{const x=BrowserWindow.getAllWindows()[0];x.restore();x.focus()}); await sleep(2000); shot('4-looked'); await log('4 looked');
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close()); await sleep(2000); shot('5-tray');
 add('Four'); await title('Daymail (4 unread)'); await sleep(8000); shot('6-tray-newmail'); await log('6 new mail, in tray');
 spawn(exe,[...args,'mailto:maya@example.org?subject=Hi%20there'],{env:{...process.env,VITE_DEV_SERVER_URL:''},stdio:'ignore'}); await sleep(5000); shot('7-mailto'); await log('7 opened by email link');
 console.log('compose:',await w.evaluate(()=>[...document.querySelectorAll('input')].map(i=>i.value).filter(Boolean).join(' | ')), '/', (await w.locator('body').innerText()).includes('maya@example.org'));
 if(WIN){ console.log('default app:',await w.evaluate(()=>window.daymail.mailto.defaultApp())); console.log(JSON.stringify(await w.evaluate(()=>window.daymail.mailto.setDefault()))); await sleep(10000); shot('8-default-apps'); }
 await app.evaluate(({app})=>app.exit(0)).catch(()=>{}); process.exit(0);
})().catch(e=>{console.error(e);shot('error');process.exit(1)});
