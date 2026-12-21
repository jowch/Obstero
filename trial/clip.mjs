// Throwaway: how reliably does the system clipboard carry a copy between browsers on this machine?
import { execFile, execFileSync } from "node:child_process";
import * as pw from "playwright";
import { encodeWebKitCustomData, addMacPasteboardType, WEBKIT_CUSTOM_TYPE, DOCS_ORIGIN } from "../src/webkitclip.ts";
import { SLICE_MIME } from "../src/docsclip.ts";
const ROUNDS = 10, URL = "https://docs.google.com/zite-test";
const html = `<!doctype html><button id=b>copy</button><div id=t contenteditable style="height:200px;border:1px solid">x</div>
<script>document.addEventListener("paste",e=>{const d=e.clipboardData;window.got={};for(const t of d.types)window.got[t]=d.getData(t);window.items=[...d.items].map(i=>i.kind+":"+i.type)})</script>`;
async function open(b){const p=await (await b.newContext()).newPage();await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:html}));await p.goto(URL);return p;}
const src = await pw.chromium.launch({headless:false}); const s = await open(src);
const targets=[];
for (const name of ["chromium","firefox","webkit"]) for (const headless of [false,true]) {
  try { const b=await pw[name].launch({headless}); targets.push({name:`${name}${headless?" headless":""}`,p:await open(b),ok:{plain:0,html:0,slice:0,cond:0},errs:new Set(),types:null}); }
  catch(e){console.log("LAUNCH FAIL",name,headless,e.message.split("\n").slice(0,4).join(" | "));}
}
let safari=0, times=[];
for (let i=0;i<ROUNDS;i++){
  const d={"text/plain":`round ${i} é●`,"text/html":`<p>round ${i} é● <!--[if supportFields]><span style='mso-element:field-begin'></span>ADDIN<![endif]-->lab</p>`,[SLICE_MIME]:JSON.stringify({round:i,s:"é●"})};
  await s.bringToFront();
  await s.evaluate(d=>{document.getElementById("b").onclick=()=>{document.addEventListener("copy",e=>{for(const[k,v]of Object.entries(d))e.clipboardData.setData(k,v);e.preventDefault()},{once:true,capture:true});window.r=document.execCommand("copy")}},d);
  await s.click("#b"); if(!await s.evaluate("window.r"))console.log("copy refused",i);
  if(process.platform==="darwin"){const t=Date.now();if(await addMacPasteboardType(execFile,WEBKIT_CUSTOM_TYPE,encodeWebKitCustomData(DOCS_ORIGIN,[["text/plain",null],[SLICE_MIME,d[SLICE_MIME]],["text/html",d["text/html"]]]),d["text/plain"]))safari++;times.push(Date.now()-t);}
  for(const t of targets){try{
    await t.p.bringToFront(); await t.p.evaluate("window.got=null"); await t.p.click("#t"); await t.p.keyboard.press("ControlOrMeta+V");
    await t.p.waitForFunction("window.got",null,{timeout:5000});
    const g=await t.p.evaluate("window.got"); t.types=await t.p.evaluate("[Object.keys(window.got),window.items]"); t.sample=g["text/html"];
    if(g["text/plain"]===d["text/plain"])t.ok.plain++; if(g["text/html"]?.includes(`round ${i} é●`))t.ok.html++; if(g["text/html"]?.includes("mso-element"))t.ok.cond++; if(g[SLICE_MIME]===d[SLICE_MIME])t.ok.slice++;
  }catch(e){t.errs.add(e.message.split("\n")[0])}}
}
console.log(`== ${process.platform}, ${ROUNDS} rounds`); if(safari||times.length)console.log("safari entry added",safari,"ms",times.join(","));
for(const t of targets)console.log(t.name,JSON.stringify(t.ok),[...t.errs].join(";"),JSON.stringify(t.types),JSON.stringify(t.sample));
try{ if(process.platform==="darwin")console.log(execFileSync("osascript",["-e","clipboard info"]).toString());
 if(process.platform==="win32")console.log(execFileSync("powershell",["-STA","-c","Add-Type -A System.Windows.Forms;$d=[Windows.Forms.Clipboard]::GetDataObject();$d.GetFormats();$d.GetData('HTML Format')"]).toString());}catch(e){console.log(e.message)}
process.exit(0);
