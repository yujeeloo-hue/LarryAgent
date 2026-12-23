import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isWireOverlayUserContent } from "../session/wireOverlay.js";
import { createSessionStore } from "./sessionRuntime.js";
import { createCocoService, type CocoPluginRuntimePort } from "./cocoService.js";
import { configureCredentialsRoot, configureLegacyKeyBridgeForTests } from "../llm/credentials.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { registerBuiltins } from "../tools/index.js";
import { setToolPermissionLevel, clearToolPermissionOverride } from "../tools/config.js";
import { getTool } from "../tools/registry.js";
import { configureHostAdapter, hostAdapter } from "../host/adapter.js";
import { createCocoExecution } from "./cocoExecution.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import type { CocoWork } from "../coco/types.js";
import type { CocoNetworkAccess } from "./cocoConversation.js";
import { messagesForPresentation } from "../session/presentation.js";
import { CocoToolRuntime } from "../coco/toolRuntime.js";

type WireMessage = { role:string;content?:unknown;tool_calls?:{function:{name:string;arguments:string}}[] };
type Reply = string | { tool:string;args:unknown;text?:string } | { tools:{tool:string;args:unknown}[];text?:string } | { partial:string; hold:Promise<void>; reasoning?:string };
async function fixture(
  reply:(messages:WireMessage[],root:string,projectId:string)=>Reply|Promise<Reply>,
  options?: {
    network?: CocoNetworkAccess;
    confirmPluginWakeEvent?: import("./cocoPluginBridge.js").CocoPluginStrictConfirmer;
    evaluatePluginGuard?: import("./cocoPluginBridge.js").CocoPluginGuardEvaluator;
    pluginWakeCoalesceMs?: number;
    pluginRuntimePort?: CocoPluginRuntimePort;
  },
) {
  const root=mkdtempSync(join(tmpdir(),"coco-native-chat-"));
  configureCredentialsRoot(root);configureLegacyKeyBridgeForTests(null);configureUserMemoryRoot(root);configurePromptDefaults(join(process.cwd(),"resources/prompts"));registerBuiltins();
  let projectId="",calls=0;
  const requests:WireMessage[][]=[],toolNames:string[][]=[];
  const server=createServer(async(req,res)=>{
    try {
      let body="";for await(const part of req)body+=String(part);
      const parsed=JSON.parse(body) as {messages:WireMessage[];tools?:{function?:{name?:string}}[]};
      const messages=parsed.messages;requests.push(messages);toolNames.push((parsed.tools??[]).flatMap(t=>t.function?.name?[t.function.name]:[]));calls++;
      const answer=await reply(messages,root,projectId);
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const send=(delta:unknown)=>res.write(`data: ${JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})}\n\n`);
      const singleTool=typeof answer!=="string"&&"tool" in answer;
      const multiTools=typeof answer!=="string"&&"tools" in answer;
      const hasTools=singleTool||multiTools;
      if(typeof answer==="string")send({content:answer});
      else if(singleTool){if(answer.text)send({content:answer.text});send({tool_calls:[{index:0,id:`call-${calls}`,type:"function",function:{name:answer.tool,arguments:typeof answer.args==="string"?answer.args:JSON.stringify(answer.args)}}]});}
      else if(multiTools){if(answer.text)send({content:answer.text});send({tool_calls:answer.tools.map((item,idx)=>({index:idx,id:`call-${calls}-${idx}`,type:"function",function:{name:item.tool,arguments:typeof item.args==="string"?item.args:JSON.stringify(item.args)}}))});}
      else {if(answer.reasoning)send({reasoning_content:answer.reasoning});send({content:answer.partial});await Promise.race([answer.hold,new Promise<void>(resolve=>res.on("close",()=>resolve()))]);}
      if(!res.destroyed){res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:hasTools?"tool_calls":"stop"}],usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30}})}\n\n`);res.end("data: [DONE]\n\n");}
    } catch(error) {res.writeHead(500).end(String(error));}
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const address=server.address();assert.ok(address&&typeof address!=="string");
  writeFileSync(join(root,"settings.json"),JSON.stringify({providers:[{id:"local",name:"Local fixture",baseUrl:`http://127.0.0.1:${address.port}/v1`,modelId:"native-chat"}],activeProviderId:"local",composerRunMode:"agent",userMemoryAutoExtract:false,topicBoundaryEnabled:false,projectMemoryAutoExtract:false,maxModelIterations:8}));
  let store=createSessionStore(root,{startBackgroundServices:false});projectId=(await store.createWorkspace({name:"Chat fixture",path:root})).id;
  let coco=createCocoService(root,store,undefined,undefined,{
    projectAwareness:false,
    ...(options?.network?{network:options.network}:{}),
    ...(options?.confirmPluginWakeEvent?{confirmPluginWakeEvent:options.confirmPluginWakeEvent}:{}),
    ...(options?.evaluatePluginGuard?{evaluatePluginGuard:options.evaluatePluginGuard}:{}),
    ...(options?.pluginWakeCoalesceMs!==undefined?{pluginWakeCoalesceMs:options.pluginWakeCoalesceMs}:{}),
    ...(options?.pluginRuntimePort?{pluginRuntimePort:options.pluginRuntimePort}:{}),
  });
  coco.start();coco.engine.command({type:"activation",action:"enable"});
  const wait=async(predicate:()=>boolean)=>{for(let i=0;i<400&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,15));assert.ok(predicate(),JSON.stringify(coco.engine.snapshot().messages.map(m=>({role:m.role,text:m.text,status:m.status}))));};
  return {root,get store(){return store;},requests,toolNames,get coco(){return coco;},wait,async send(text:string){coco.engine.command({type:"chat",text,workspaceId:projectId});await wait(()=>!coco.engine.snapshot().chatJob&&coco.engine.snapshot().messages.at(-1)?.role==="assistant");},async recreateService(){coco.stop();await coco.shutdown();store.memorySync.stop();store.database.close();store=createSessionStore(root,{startBackgroundServices:false});coco=createCocoService(root,store,undefined,undefined,{projectAwareness:false});coco.start();},async close(){coco.stop();await coco.shutdown();store.memorySync.stop();store.database.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}};
}
const isPromptUser=(message:WireMessage)=>message.role==="user"&&!isWireOverlayUserContent(String(message.content??""));
const currentTurn=(messages:WireMessage[])=>{let index=messages.length-1;while(index>=0&&!isPromptUser(messages[index]!))index--;return messages.slice(index);};
const latestPrompt=(messages:WireMessage[])=>String([...messages].reverse().find(isPromptUser)?.content??"");
const submitted=(messages:WireMessage[],name:string)=>currentTurn(messages).some(m=>m.tool_calls?.some(c=>c.function.name===name));
function queueReference(f: Awaited<ReturnType<typeof fixture>>) {
  const workspaceId = f.store.listWorkspaces().find(w => w.path === f.root)!.id;
  f.coco.engine.repository.put("work", { id: "queue-reference", goalId: "reference-goal", title: "Referenced queue work", objective: "Review this selected work", workspaceId, status: "draft", priority: 0, dependsOn: [], steps: [], acceptance: [], deliverables: [], scheduleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "local", createdAt: Date.now(), updatedAt: Date.now(), summary: "", timeline: [] });
  return "queue-reference";
}

test("queued Chat follow-ups drain through the commander with its tools and FIFO edits", { timeout: 20000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => {
    const latest = latestPrompt(messages);
    if (latest === "Hold the first reply.") return { partial: "Working on the first reply.", hold };
    if (latest === "Edited queued prompt") assert.match(JSON.stringify(messages), /Referenced queue work/, "deferred follow-up preserves its selected reference");
    return submitted(messages, "coco_memory") ? `Commander answered: ${latest}` : { tool: "coco_memory", args: { action: "read" } };
  });
  try {
    f.coco.engine.command({ type: "chat", text: "Hold the first reply." });
    await f.wait(() => f.coco.engine.snapshot().messages.some(m => m.text === "Working on the first reply."));
    const id = f.coco.engine.snapshot().chat!.sessionId;
    const a = f.store.enqueuePrompt({ sessionId: id, userText: "First queued prompt", cocoWorkId: queueReference(f) }).queued;
    const b = f.store.enqueuePrompt({ sessionId: id, userText: "Second queued prompt" }).queued;
    const removed = f.store.enqueuePrompt({ sessionId: id, userText: "Discard me" }).queued;
    f.store.updateQueuedPromptText(id, a.id, "Edited queued prompt");
    f.store.moveQueuedPromptToFront(id, b.id); f.store.removeQueuedPrompt(id, removed.id);
    assert.equal(f.store.getSession(id)!.messages.filter(m => m.role === "user").length, 1, "queue stays outside transcript until sent");
    release();
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.store.getSession(id)!.messages.filter(m => m.role === "user").length === 3);
    const session = f.store.getSession(id)!;
    assert.equal(session.source, "coco_chat");
    assert.equal(session.status, "idle");
    assert.deepEqual(session.messages.filter(m => m.role === "user").map(m => m.parts.filter(p => p.type === "text").map(p => p.text).join("")), ["Hold the first reply.", "Second queued prompt", "Edited queued prompt"]);
    assert.equal(session.messages.flatMap(m => m.parts).filter(p => p.type === "tool_call" && p.name === "coco_memory").length, 2, "every drained turn retains commander tools");
    assert.equal(f.store.listPromptQueue(id).length, 0);
    assert.equal(f.coco.engine.snapshot().messages.filter(m => m.role === "user").length, 3);
  } finally { release(); await f.close(); }
});

test("the Chat session exists before the first message and the ordinary composer path reaches the commander", { timeout: 20000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => {
    const latest = latestPrompt(messages);
    if (latest === "Hold this reply.") return { partial: "Holding.", hold };
    if (latest === "Queued with a reference") assert.match(JSON.stringify(messages), /Referenced queue work/, "queued composer prompt keeps its work reference");
    return submitted(messages, "coco_memory") ? `Answered: ${latest}` : { tool: "coco_memory", args: { action: "read" } };
  });
  try {
    await f.wait(() => Boolean(f.coco.engine.snapshot().chat?.sessionId));
    const id = f.coco.engine.snapshot().chat!.sessionId;
    const session = f.store.getSession(id)!;
    assert.equal(session.source, "coco_chat");
    assert.equal(session.messages.length, 0, "an empty Chat session is ready for the composer");
    assert.deepEqual(await f.store.startTurn({ sessionId: id, userText: "Hold this reply.", fullPermissions: false }), { sessionId: id });
    await f.wait(() => f.store.isTurnActive(id) && f.coco.engine.snapshot().messages.some(m => m.text === "Holding."));
    await assert.rejects(f.store.startTurn({ sessionId: id, userText: "No direct turn while running", fullPermissions: false }));
    f.store.enqueuePrompt({ sessionId: id, userText: "Queued with a reference", cocoWorkId: queueReference(f) });
    release();
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.store.getSession(id)!.messages.filter(m => m.role === "user").length === 2 && !f.store.isTurnActive(id));
    const after = f.store.getSession(id)!;
    assert.deepEqual(after.messages.filter(m => m.role === "user").map(m => m.parts.filter(p => p.type === "text").map(p => p.text).join("")), ["Hold this reply.", "Queued with a reference"]);
    assert.ok(f.toolNames.every(names => names.includes("coco_work")), "every composer turn runs with commander tools");
    assert.equal(f.coco.engine.snapshot().chat?.sessionId, id, "the composer path keeps one Chat session");
    f.coco.engine.command({ type: "settings", settings: { ...f.coco.engine.snapshot().settings, enabled: false } });
    await assert.rejects(f.store.startTurn({ sessionId: id, userText: "While disabled", fullPermissions: false }), /CoCo is not ready/);
  } finally { release(); await f.close(); }
});

test("Chat insertion waits for the current step, can be cancelled, and remains in the same job", { timeout: 15000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => {
    if (latestPrompt(messages).includes("Inserted correction")) {
      assert.match(JSON.stringify(messages), /Referenced queue work/, "inserted prompt carries its selected reference on the wire");
      return "I incorporated the correction.";
    }
    return { partial: "Finishing the current step.", hold };
  });
  try {
    f.coco.engine.command({ type: "chat", text: "Think through the original goal." });
    await f.wait(() => f.coco.engine.snapshot().messages.some(m => m.text === "Finishing the current step."));
    const id = f.coco.engine.snapshot().chat!.sessionId, job = f.coco.engine.snapshot().chatJob!.id;
    const q = f.store.enqueuePrompt({ sessionId: id, userText: "Inserted correction", cocoWorkId: queueReference(f) }).queued;
    assert.equal(f.store.promoteQueuedPrompt(id, q.id).ok, true);
    assert.equal(f.store.deferQueuedPrompt(id, q.id).ok, true);
    assert.equal(f.store.listPromptQueue(id)[0]!.mode, "deferred");
    f.store.promoteQueuedPrompt(id, q.id);
    assert.equal(f.requests.length, 1, "arming does not abort the active request");
    assert.equal(f.coco.engine.snapshot().chatJob!.id, job);
    assert.equal(f.store.getSession(id)!.messages.filter(m => m.role === "user").length, 1);
    release(); await f.wait(() => !f.coco.engine.snapshot().chatJob);
    assert.equal(f.store.listPromptQueue(id).length, 0);
    assert.equal(f.store.getSession(id)!.messages.filter(m => m.role === "user").length, 2);
    assert.ok(!JSON.stringify(f.store.getSession(id)!.messages).includes("CoCo work references selected"), "reference context stays out of the visible transcript");
    assert.ok(f.store.getSession(id)!.messages.some(m => m.parts.some(p => p.type === "text" && p.text.includes("I incorporated"))));
    assert.equal(f.coco.engine.snapshot().messages.filter(m => m.role === "user").length, 1, "insertion does not schedule a second commander job");
  } finally { release(); await f.close(); }
});

test("stopping keeps Chat prompts, disarms insertion, and Send now re-enters CoCo", { timeout: 15000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => latestPrompt(messages) === "Hold this reply."
    ? { partial: "A partial answer.", hold } : "The queued follow-up is answered.");
  try {
    f.coco.engine.command({ type: "chat", text: "Hold this reply." });
    await f.wait(() => f.coco.engine.snapshot().messages.some(m => m.text === "A partial answer."));
    const id = f.coco.engine.snapshot().chat!.sessionId;
    const q = f.store.enqueuePrompt({ sessionId: id, userText: "Continue the conversation." }).queued;
    f.store.promoteQueuedPrompt(id, q.id);
    f.coco.engine.command({ type: "chatControl", action: "stop" });
    await f.wait(() => !f.coco.engine.snapshot().chatJob);
    assert.equal(f.store.listPromptQueue(id)[0]?.mode, "deferred");
    assert.equal(f.requests.length, 1);
    assert.equal(f.store.promoteQueuedPrompt(id, q.id).started, true);
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.store.getSession(id)!.messages.filter(m => m.role === "user").length === 2);
    assert.equal(f.store.getSession(id)!.source, "coco_chat");
    assert.equal(f.store.listPromptQueue(id).length, 0);
    const kept = f.store.enqueuePrompt({ sessionId: id, userText: "Keep this if the service is stopped." }).queued;
    f.coco.stop();
    assert.equal(f.store.promoteQueuedPrompt(id, kept.id).ok, false);
    assert.equal(f.store.listPromptQueue(id)[0]?.id, kept.id, "an unavailable commander never falls back to an app turn or loses a prompt");
  } finally { release(); await f.close(); }
});

test("promoting a queued prompt during a greeting steers the same turn", { timeout: 15000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => latestPrompt(messages).includes("A real user request.")
    ? "Your request was received."
    : { partial: "Welcome back.", hold });
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => f.coco.engine.snapshot().messages.some(m => m.text === "Welcome back."));
    const snapshot = f.coco.engine.snapshot();
    const id = snapshot.chat!.sessionId;
    const turnId = f.store.getTurnLifecycle(id)?.turnId;
    assert.ok(turnId);
    const q = f.store.enqueuePrompt({ sessionId: id, userText: "A real user request." }).queued;
    const promoted = f.store.promoteQueuedPrompt(id, q.id);
    assert.equal(promoted.ok, true);
    assert.equal(promoted.started, undefined);
    assert.equal(f.requests.length, 1);
    assert.equal(f.coco.engine.snapshot().chatJob?.id, snapshot.chatJob?.id);
    release();
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.store.getSession(id)!.messages.filter(m => m.role === "user").length === 1);
    assert.match(JSON.stringify(f.store.getSession(id)!.messages), /Your request was received/);
    assert.equal(f.store.getTurnLifecycle(id)?.turnId, turnId);
    assert.equal(f.store.getTurnLifecycle(id)?.state, "completed");
    assert.equal(f.store.listPromptQueue(id).length, 0);
  } finally { release(); await f.close(); }
});

test("Markdown conversation uses one persistent Larry session across follow-ups and service restart",{timeout:15000},async()=>{
  const f=await fixture(messages=>{
    const latest=latestPrompt(messages);
    if(latest.includes("remember"))return "- I will remember **Cedar**.\n- We can discuss the goal before creating work.";
    assert.ok(messages.some(m=>m.role==="user"&&String(m.content).includes("remember Cedar")),"prior user turns remain actual user messages");
    assert.ok(messages.some(m=>m.role==="assistant"&&String(m.content).startsWith("- I will remember")),"prior assistant Markdown remains in the transcript");
    return "Your project name is **Cedar**.";
  });
  try{
    await f.send("Please remember Cedar while we discuss this.");const id=f.coco.engine.snapshot().chat!.sessionId;
    assert.match(f.coco.engine.snapshot().messages.at(-1)!.text,/^- I will remember/);assert.equal(f.coco.engine.snapshot().work.length,0);
    assert.equal(f.store.getSession(id)?.source,"coco_chat");assert.equal(f.store.listSessions().length,0,"internal CoCo chat is not duplicated in project task lists");
    await f.send("What is the project name?");assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);
    await f.recreateService();await f.send("What was the project name again?");assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);
    assert.equal(f.store.getSession(id)?.messages.filter(m=>m.role==="user").length,3);
    assert.equal(getTool("coco_work"),undefined,"commander tools are not registered globally");
  }finally{await f.close();}
});

test("task arguments are validated as native tool calls and corrected through tool feedback",{timeout:15000},async()=>{
  let submittedCount=0;
  const f=await fixture((messages,_root,workspaceId)=>{
    const turn=currentTurn(messages);
    if(submittedCount===0){submittedCount++;return {text:"This is a review-only request, so I will save a draft plan and leave execution to you.",tool:"coco_work",args:{action:"submit",plan:{reply:"Proposed work",planOnly:true,work:[{key:"review",title:"Review the project",objective:"Review the project before making changes",workspaceId,steps:["Inspect existing code"],acceptance:[]}],scheduleSuggestions:[]}}};}
    if(submittedCount===1){assert.match(JSON.stringify(turn.filter(m=>m.role==="tool")),/acceptance/);submittedCount++;return {text:"The first plan was rejected for a missing acceptance criterion; saving it with one now.",tool:"coco_work",args:{action:"submit",plan:{reply:"Saved a review plan",planOnly:true,work:[{key:"review",title:"Review the project",objective:"Review the project before making changes",workspaceId,steps:["Inspect existing code"],acceptance:[{id:"review",kind:"review",description:"Findings cite concrete code locations"}]}],scheduleSuggestions:[]}}};}
    return "- The review plan is saved as a draft.\n- I have not executed it.";
  });
  try{await f.send("Plan a review; do not execute yet.");const snapshot=f.coco.engine.snapshot();assert.equal(snapshot.work.length,1);assert.equal(snapshot.work[0]?.status,"draft");assert.equal(submittedCount,2);assert.match(snapshot.messages.at(-1)?.text??"",/^- The review plan/);const chat=f.store.getSession(snapshot.chat!.sessionId)!;assert.equal(chat.messages.flatMap(m=>m.parts.filter(p=>p.type==="tool_call")).length,2);}finally{await f.close();}
});

test("a goal dispatch before any written reply is refused, and planning starts only after CoCo answers",{timeout:20000},async()=>{
  let phase=0;
  const planArgs={action:"plan",objective:"Review the module before changing it",planOnly:true};
  const f=await fixture((messages,_root,workspaceId)=>{
    const system=messages.filter(m=>m.role==="system").map(m=>String(m.content??"")).join("\n");
    if(system.includes("You are CoCo, the user's collaborator"))return JSON.stringify({reply:"The review plan is ready as a draft.",planOnly:true,work:[{key:"review",title:"Review the module",objective:"Inspect the module before changing it",workspaceId,steps:["Inspect the implementation"],acceptance:[{id:"findings",kind:"review",description:"Findings identify concrete code locations"}]}],scheduleSuggestions:[]});
    phase++;
    if(phase===1)return {tool:"coco_work",args:{...planArgs,workspaceId}};
    if(phase===2)return {text:"A plan-only review of the module: I will hand it to background planning.",tool:"coco_work",args:{...planArgs,workspaceId}};
    return "Planning is running; I will report once the draft is ready.";
  });
  try{
    await f.send("Plan a module review; do not execute yet.");
    const chat=f.store.getSession(f.coco.engine.snapshot().chat!.sessionId)!;
    const results=chat.messages.flatMap(m=>m.parts).filter(p=>p.type==="tool_result");
    assert.ok(results.some(p=>JSON.stringify(p).includes("Nothing has been written")),"dispatching before any reply is refused with a corrective tool result");
    assert.ok(phase>=2,"the same dispatch is accepted only after a reply text exists in the turn");
    const dispatches=chat.messages.filter(m=>m.parts.some(p=>p.type==="tool_call"&&(p as {name?:string}).name==="coco_work"));
    assert.equal(dispatches.length,2,"the refused dispatch is retried once");
    assert.ok(dispatches[0]!.parts.every(p=>p.type!=="text"||!p.text.trim()),"the refused attempt carries no reply text");
    assert.ok(dispatches.at(-1)!.parts.some(p=>p.type==="text"&&p.text.trim()!==""),"the accepted dispatch writes the reply in the same message");
    await f.wait(()=>f.coco.engine.snapshot().work.length===1);
    assert.equal(f.coco.engine.snapshot().work[0]?.status,"draft");
  }finally{await f.close();}
});

test("a native ask_user question can be answered in CoCo's ordinary message box",{timeout:15000},async()=>{
  const f=await fixture(messages=>!submitted(messages,"ask_user")?{tool:"ask_user",args:{question:"Which scope should we review?",options:[{label:"Only the parser"},{label:"The entire project"}]}}:"I will review only the parser based on your answer.");
  try{
    f.coco.engine.command({type:"chat",text:"Help me choose a scope."});await f.wait(()=>Boolean(f.coco.engine.snapshot().chat?.question));
    const id=f.coco.engine.snapshot().chat!.sessionId;
    f.coco.engine.command({type:"chat",text:"Only the parser"});await f.wait(()=>!f.coco.engine.snapshot().chatJob);
    assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);assert.match(f.coco.engine.snapshot().messages.at(-1)?.text??"",/only the parser/);
    const transcript=JSON.stringify(f.store.getSession(id)?.messages);assert.match(transcript,/selected_options/);assert.match(transcript,/Only the parser/);assert.equal(f.store.getSession(id)?.messages.filter(m=>m.role==="user").length,1,"answer resumes the existing turn instead of starting a second one");
  }finally{await f.close();}
});

test("chatControl answer preserves optionDetails, forwards comment to ask_user, and appends quoted teamChatMessage",{timeout:15000},async()=>{
  const f=await fixture(messages=>!submitted(messages,"ask_user")?{tool:"ask_user",args:{question:"Which rollout channel?",options:[{label:"Canary",description:"20% devices first",recommended:true},{label:"Stable",description:"Roll out to everyone"}]}}:"Proceeding with canary.");
  try{
    f.coco.engine.command({type:"chat",text:"Prepare release."});await f.wait(()=>Boolean(f.coco.engine.snapshot().chat?.question));
    const q=f.coco.engine.snapshot().chat!.question!;
    const id=f.coco.engine.snapshot().chat!.sessionId;
    assert.deepEqual(q.optionDetails,[{label:"Canary",description:"20% devices first",recommended:true},{label:"Stable",description:"Roll out to everyone"}]);
    f.coco.engine.command({type:"chatControl",action:"answer",requestId:q.requestId,selected:"Canary",custom:false,comment:"Check reconnect rate"});
    await f.wait(()=>!f.coco.engine.snapshot().chatJob);
    const transcript=JSON.stringify(f.store.getSession(id)?.messages);
    assert.match(transcript,/Check reconnect rate/);
    const teamMsg=f.coco.engine.snapshot().teamChatMessages?.find(m=>m.id===`answer-${q.requestId}`);
    assert.equal(teamMsg?.text,"Canary");
    assert.deepEqual(teamMsg?.askQuote,{question:"Which rollout channel?",comment:"Check reconnect rate"});
  }finally{await f.close();}
});

test("consecutive ask_user tool calls expose questionStep progress with prior answered summary",{timeout:15000},async()=>{
  const f=await fixture(messages=>!submitted(messages,"ask_user")?{tools:[
    {tool:"ask_user",args:{question:"Rollout channel?",options:[{label:"Canary"},{label:"Stable"}]}},
    {tool:"ask_user",args:{question:"Cleanup cache?",options:[{label:"Keep 7d"},{label:"Remove"}]}},
  ]}:"All set.");
  try{
    f.coco.engine.command({type:"chat",text:"Ship release."});
    await f.wait(()=>Boolean(f.coco.engine.snapshot().chat?.question));
    const firstChat=f.coco.engine.snapshot().chat!;
    assert.equal(firstChat.question?.question,"Rollout channel?");
    assert.deepEqual(firstChat.questionStep,{
      batchId:firstChat.question!.toolCallId,
      index:0,
      total:2,
      answered:[],
      upcoming:[{index:1,id:firstChat.question!.toolCallId.replace(/-0$/,"-1"),question:"Cleanup cache?",options:["Keep 7d","Remove"],allowCustom:true,allowMultiple:false}],
    });
    f.coco.engine.command({type:"chatControl",action:"answer",requestId:firstChat.question!.requestId,selected:"Canary",custom:false,comment:"20% first"});
    await f.wait(()=>f.coco.engine.snapshot().chat?.question?.question==="Cleanup cache?");
    const secondChat=f.coco.engine.snapshot().chat!;
    assert.deepEqual(secondChat.questionStep,{
      batchId:firstChat.question!.toolCallId,
      index:1,
      total:2,
      answered:[{index:0,question:"Rollout channel?",answer:"Canary",comment:"20% first"}],
    });
    f.coco.engine.command({type:"chatControl",action:"answer",requestId:secondChat.question!.requestId,selected:"Keep 7d",custom:false});
    await f.wait(()=>!f.coco.engine.snapshot().chatJob);
    assert.equal(f.coco.engine.snapshot().chat?.questionStep,undefined);
  }finally{await f.close();}
});

test("CoCo Chat uses the ordinary tool confirmation and continues in the same session",{timeout:15000},async()=>{
  const f=await fixture((messages,root)=>!submitted(messages,"write_file")?{tool:"write_file",args:{path:join(root,"confirmed.txt"),content:"confirmed"}}:"The confirmed file was written.");setToolPermissionLevel("write_file",2);
  try{
    f.coco.engine.command({type:"chat",text:"Write the fixture file after confirmation."});await f.wait(()=>Boolean(f.coco.engine.snapshot().chat?.approval));
    const approval=f.coco.engine.snapshot().chat!.approval!;
    assert.equal(approval.toolName,"write_file");
    assert.throws(()=>f.coco.engine.command({type:"chatControl",action:"approval",requestId:"stale",approved:true}),/no longer current/);
    f.coco.engine.command({type:"chatControl",action:"approval",requestId:approval.requestId,approved:true});await f.wait(()=>!f.coco.engine.snapshot().chatJob);
    assert.equal(readFileSync(join(f.root,"confirmed.txt"),"utf8"),"confirmed");assert.equal(f.coco.engine.snapshot().chat?.approval,undefined);
  }finally{clearToolPermissionOverride("write_file");await f.close();}
});

test("partial Markdown is visible before completion; stopping and continuing preserve the native session",{timeout:15000},async()=>{
  let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});let calls=0;
  const f=await fixture(messages=>++calls===1?{partial:"- I am working through the existing context.",hold}:"Continued from the saved partial response.");
  try{
    f.coco.engine.command({type:"chat",text:"Think through this goal."});await f.wait(()=>f.coco.engine.snapshot().messages.some(m=>m.role==="assistant"&&m.status==="streaming"&&m.text.startsWith("- I am")));
    const id=f.coco.engine.snapshot().chat!.sessionId;f.coco.engine.command({type:"chatControl",action:"stop"});await f.wait(()=>!f.coco.engine.snapshot().chatJob);
    assert.equal(f.coco.engine.snapshot().messages.at(-1)?.status,"stopped");release();await f.send("Continue from where you stopped.");
    assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);assert.match(JSON.stringify(f.requests.at(-1)),/I am working through/);
  }finally{release();await f.close();}
});

test("a failed provider reply retries as a hidden native continuation in the same session",{timeout:15000},async()=>{
  let requests=0;
  const f=await fixture(messages=>{
    if(++requests===1)throw new Error("Temporary fixture provider failure");
    assert.ok(messages.some(m=>m.role==="user"&&String(m.content).includes("Keep the original goal")));
    return "- Continued the original conversation after the temporary failure.";
  });
  try{
    await f.send("Keep the original goal and explain your approach.");const id=f.coco.engine.snapshot().chat!.sessionId;
    const session=f.store.getSession(id)!;assert.equal(session.status,"error");
    const error=[...session.messages].reverse().find(m=>m.parts.some(p=>p.type==="text"&&p.error));assert.ok(error);
    assert.equal(f.store.removeTurnError(id,error.id).ok,true);
    f.coco.engine.command({type:"chat",text:"Continue the interrupted response using the original goal and saved tool results.",continuation:"retry"});
    await f.wait(()=>!f.coco.engine.snapshot().chatJob&&f.coco.engine.snapshot().messages.at(-1)?.status==="completed");
    assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);assert.equal(f.store.getSession(id)?.status,"idle");assert.equal(f.coco.engine.snapshot().work.length,0);
    assert.match(f.coco.engine.snapshot().messages.at(-1)?.text??"",/Continued the original/);
  }finally{await f.close();}
});

test("turning CoCo off stops manual chat; re-enabling preserves the session across cooldown",{timeout:15000},async()=>{
  let release!:()=>void,calls=0;const hold=new Promise<void>(resolve=>{release=resolve;});
  const f=await fixture(()=>++calls===1?{partial:"We can continue discussing the goal.",hold}:"The conversation is still available.");
  try{
    f.coco.engine.command({type:"chat",text:"Discuss the goal while automation runs."});
    await f.wait(()=>Boolean(f.coco.engine.snapshot().chatJob)&&f.coco.engine.snapshot().messages.some(m=>m.text.includes("We can continue")));
    const id=f.coco.engine.snapshot().chat!.sessionId;
    assert.throws(() => f.coco.engine.command({type:"settings",settings:{...f.coco.engine.snapshot().settings,enabled:false}}), /Stop all running CoCo tasks/);
    f.coco.engine.command({type:"settings",settings:{...f.coco.engine.snapshot().settings,enabled:false},stopRunning:true});
    release();
    await f.wait(()=>!f.coco.engine.snapshot().chatJob&&!f.store.isTurnActive(id));
    assert.throws(()=>f.coco.engine.command({type:"chat",text:"Discuss while disabled."}),/Enable CoCo/);
    assert.equal(f.coco.engine.snapshot().state,"paused");assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);
    f.coco.engine.command({type:"settings",settings:{...f.coco.engine.snapshot().settings,enabled:true}});
    const limit = f.coco.engine.settings().dailyTokens;
    f.coco.engine.budget.record({id:"exhausted-automation",tokens:limit,estimated:false,purpose:"execute"});
    await f.send("Answer while automatic work is cooling down.");
    assert.equal(f.coco.engine.snapshot().state,"cooldown");assert.ok(f.coco.engine.snapshot().budget.daily>limit,"chat usage during cooldown is counted toward the shared budget");assert.equal(f.coco.engine.snapshot().chat?.sessionId,id);
  }finally{release();await f.close();}
});

test("goal planning runs independently and delivers its result after the current native reply",{timeout:15000},async()=>{
  let startPlanning=false,releasePlan!:()=>void,releaseChat!:()=>void;
  const planning=new Promise<void>(resolve=>{releasePlan=resolve;}),chatting=new Promise<void>(resolve=>{releaseChat=resolve;});
  const f=await fixture(async(messages,_root,workspaceId)=>{
    const first=messages.filter((m: {role:string})=>m.role==="system").map((m: {content?:unknown})=>String(m.content??"")).join("\n");
    if(first.includes("You are CoCo, the user's collaborator")){
      startPlanning=true;await planning;
      return JSON.stringify({reply:"The review plan is ready as a draft.",planOnly:true,work:[{key:"review",title:"Review the module",objective:"Inspect the module before changing it",workspaceId,steps:["Inspect the implementation"],acceptance:[{id:"findings",kind:"review",description:"Findings identify concrete code locations"}]}],scheduleSuggestions:[]});
    }
    const prompt=latestPrompt(messages);
    if(prompt.includes("Hold this discussion"))return {partial:"We can keep discussing while planning finishes.",hold:chatting};
    if(prompt.includes("Can we discuss"))return "Yes, we can discuss the goal without waiting for the planner.";
    const turn=currentTurn(messages),spoke=turn.some(m=>m.role==="assistant"&&String(m.content??"").trim()!=="");
    if(spoke&&submitted(messages,"coco_work"))return "I handed the goal to background planning. We can keep talking.";
    return {text:"A plan-only review of the module: I will hand it to background planning and we can keep discussing meanwhile.",tool:"coco_work",args:{action:"plan",objective:"Review the module before making changes",workspaceId,planOnly:true}};
  });
  try{
    await f.send("Plan a module review; do not execute yet.");await f.wait(()=>startPlanning);
    assert.equal(f.coco.engine.snapshot().planningJob?.kind,"plan");assert.equal(f.coco.engine.snapshot().work.length,0);
    await f.send("Can we discuss the goal while you plan it?");assert.ok(f.coco.engine.snapshot().pendingPlans?.length);
    assert.match(f.coco.engine.snapshot().messages.at(-1)?.text??"",/without waiting for the planner/);
    f.coco.engine.command({type:"chat",text:"Hold this discussion while the background plan finishes."});
    await f.wait(()=>f.coco.engine.snapshot().messages.some(m=>m.status==="streaming"&&m.text.includes("We can keep discussing")));
    const id=f.coco.engine.snapshot().chat!.sessionId;releasePlan();
    await f.wait(()=>f.coco.engine.snapshot().work[0]?.status==="draft"&&!f.coco.engine.snapshot().pendingPlans?.length);
    assert.equal(f.store.isTurnActive(id),true);assert.ok(!JSON.stringify(f.store.getSession(id)?.messages).includes("**Plan ready**"),"background output does not mutate an active native reply");
    releaseChat();await f.wait(()=>!f.coco.engine.snapshot().chatJob);
    assert.match(JSON.stringify(f.store.getSession(id)?.messages),/\*\*Plan ready\*\*/);assert.equal(f.coco.engine.snapshot().work.length,1);
    assert.equal(f.coco.engine.repository.list<{status:string}>("chatNotice")[0]?.status,"delivered");
  }finally{releasePlan();releaseChat();await f.close();}
});

test("page wake uses natural small talk, persists as assistant speech, and never fabricates a user request", { timeout: 15000 }, async () => {
  const f = await fixture(messages => JSON.stringify(messages).includes("You are CoCo greeting the user")
    ? (() => {
      assert.ok(messages.some(m => m.role === "user"), "wire keeps a user-role message (GLM rejects user-less windows)");
      const last = messages.at(-1);
      assert.equal(last?.role, "user");
      assert.match(String(last?.content), /Automatic CoCo visit, not a user message/, "the last answered exchange is never the newest user turn on the wire");
      return "Welcome back. How has your morning been?";
    })()
    : "We can keep talking.");
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.coco.engine.snapshot().messages.some(m => m.text.includes("How has your morning")));
    assert.equal(f.coco.engine.snapshot().messages.filter(m => m.role === "user").length, 0);
    await f.send("Hello, let's talk.");
    const sessionId = f.coco.engine.snapshot().chat!.sessionId;
    const transcript = f.store.getSession(sessionId)!;
    assert.equal(transcript.messages.filter(m => m.role === "user").length, 1);
    assert.equal(transcript.messages.filter(m => m.role === "assistant" && JSON.stringify(m.parts).includes("How has your morning")).length, 1);
    const before = f.requests.length;
    f.coco.engine.command({ type: "wake" }); await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.requests.length, before, "a rapid remount does not greet again");
    f.coco.engine.repository.setMeta("lastVisitWake", 0);
    f.coco.engine.command({ type: "wake" }); await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.requests.length, before, "unchanged content stays quiet beyond the old remount throttle");
    f.coco.engine.repository.setMeta("visitState", { fingerprint: "new-task-progress", spokenAt: 0 });
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.store.getSession(sessionId)!.messages.filter(m => m.role === "assistant" && JSON.stringify(m.parts).includes("How has your morning")).length === 2);
    assert.equal(f.store.getSession(sessionId)!.messages.filter(m => m.role === "user").length, 1, "native notices do not create a synthetic user turn");
    await f.recreateService();
    assert.ok(f.store.getSession(sessionId)?.messages.some(m => m.role === "assistant" && JSON.stringify(m.parts).includes("How has your morning")));
  } finally { await f.close(); }
});

test("native Chat creates a delegated scheduled task already enabled without a Confirm step", { timeout: 15000 }, async () => {
  const f = await fixture((messages, _root, workspaceId) => submitted(messages, "coco_work") ? "I'll follow up on the report." : {
    text: "A recurring follow-up on the report; I will set it up as a scheduled task you can see in CoCo.",
    tool:"coco_work",args:{action:"submit",plan:{ reply: "Following up on the report", work: [], scheduleSuggestions: [{ name: "Report follow-up", objective: "Follow the report already requested by the user", mode: "inspection", scope: { all: false, workspaceIds: [workspaceId], excludedWorkspaceIds: [] }, enabled: true, cadence: { kind: "minute", n: 15 }, acceptance: [] }] }},
  });
  try {
    await f.send("Keep following up on the report for me.");
    const schedule = f.coco.engine.snapshot().schedules[0]!;
    assert.equal(schedule.confirmed, true); assert.equal(schedule.enabled, true); assert.equal(schedule.origin, "coco");
    assert.ok(schedule.nextRunAt > Date.now()); assert.equal(f.coco.engine.snapshot().toolApprovals?.length, 0);
  } finally { await f.close(); }
});

test("reopening with nothing running and nothing recorded sends no model request and leaves no background check", { timeout: 20000 }, async () => {
  const f = await fixture(() => "I will keep our discussion in context.");
  try {
    await f.send("Let's discuss the report before taking any action.");
    const requests = f.requests.length;
    await f.recreateService();
    await new Promise(resolve => setTimeout(resolve, 1500));
    await f.wait(() => !f.coco.engine.snapshot().planningJob && !f.coco.engine.snapshot().chatJob);
    assert.equal(f.requests.length, requests, "no ledger entries and no restart interruption: CoCo stays asleep");
    assert.equal(f.coco.engine.repository.list("backgroundSession").length, 0);
    assert.equal(f.coco.engine.snapshot().work.length, 0); assert.equal(f.coco.engine.snapshot().schedules.length, 0);
  } finally { await f.close(); }
});


test("an interactive turn carries live coordination data in the trailing note, not the system prefix", { timeout: 20000 }, async () => {
  const f = await fixture(() => "Noted.");
  try {
    const workspaceId = f.store.listWorkspaces().find(w => w.path === f.root)!.id;
    for (const [index, title] of ["One", "Two", "Three", "Four"].entries())
      f.coco.engine.repository.put("work", { id: `work-${index}`, goalId: "g", title, objective: `Objective ${title}`, workspaceId, status: "draft", priority: 0, dependsOn: [], steps: [], acceptance: [], deliverables: [], scheduleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "local", createdAt: Date.now(), updatedAt: Date.now() + index, summary: "", timeline: [] });
    await f.send("How are things going?");
    const messages = f.requests.at(-1)!, systems = messages.filter(m => m.role === "system").map(m => String(m.content));
    assert.ok(!systems.some(s => s.includes("Live coordination context")), "no coordination JSON in the system prefix");
    const note = messages.at(-1)!, content = String(note.content);
    assert.equal(note.role, "user");
    assert.match(content, /^\[Role overlay — ephemeral, not from the user\]\nLive coordination context/);
    assert.match(content, /coco_context/, "the note names the on-demand reader");
    const payload = JSON.parse(content.slice(content.indexOf("{")));
    assert.equal(payload.workTotal, 4);
    assert.deepEqual(payload.recentWork.map((work: { title: string }) => work.title), ["Four", "Three", "Two"], "only the three most recently updated work items");
    assert.equal(payload.sessions, undefined, "sessions are not injected");
    const sessionId = f.coco.engine.snapshot().chat!.sessionId!;
    assert.ok(!JSON.stringify(f.store.getSession(sessionId)!.messages).includes("Live coordination context"), "the note never lands in the transcript");
  } finally { await f.close(); }
});

test("an autonomous wake sends [AUTONOMOUS] in a lean prefix, the briefing as the trailing note, and no plan tools", { timeout: 20000 }, async () => {
  const f = await fixture(() => "Noted the new project.");
  try {
    f.coco.engine.recordWake({ kind: "workspace_added", workspaceId: "octo", workspaceName: "Octo Notes", workspacePath: "/tmp/octo" }, true);
    await f.wait(() => f.requests.length === 1 && !f.coco.engine.snapshot().chatJob);
    const messages = f.requests[0]!, systems = messages.filter(m => m.role === "system").map(m => String(m.content));
    assert.ok(systems.some(s => s.startsWith("[AUTONOMOUS]\n# Autonomous execution")), "home exec prompt follows AGENT");
    assert.ok(systems.findIndex(s => s.startsWith("[AUTONOMOUS]")) > systems.findIndex(s => s.startsWith("[COCO_MEMORY]")));
    assert.ok(!systems.some(s => s.includes("Current coordination context")), "no coordination JSON");
    assert.ok(!systems.some(s => s.includes("Wake:")), "the briefing is not in the system prefix");
    const last = messages.at(-1)!;
    assert.equal(last.role, "user");
    assert.match(String(last.content), /\[Automatic CoCo wake, not a user message\] The user has sent nothing new\. Follow \[AUTONOMOUS\]\./);
    assert.match(String(last.content), /Wake: workspace added[\s\S]*Workspaces\n- Added: Octo Notes — \/tmp\/octo/);
    const tools = f.toolNames[0]!;
    assert.ok(tools.includes("coco_work") && tools.includes("coco_memory"));
    for (const denied of ["fsm_route", "write_plan_doc", "adopt_plan_doc", "create_plan", "update_plan", "complete_plan", "ask_user", "request_full_permissions"]) assert.ok(!tools.includes(denied), denied);
    await f.wait(() => f.coco.engine.repository.list<{ deliveredAt?: number }>("wakeEntry").every(e => e.deliveredAt));
  } finally { await f.close(); }
});

test("workspace creation uses the saved wake preference after restarting CoCo", { timeout: 20000 }, async () => {
  const f = await fixture(() => "Noted the new project.");
  try {
    f.coco.engine.command({ type: "wakeSettings", events: { workspace_added: false, vcs: false } });
    await f.recreateService();
    assert.equal(f.coco.engine.settings().wakeEvents?.workspace_added, false);

    const addProject = async (name: string) => {
      const path = join(f.root, name);
      mkdirSync(path);
      return f.store.createWorkspace({ name, path });
    };
    await addProject("Quiet project");
    assert.deepEqual(f.coco.engine.repository.list("wakeEntry"), []);

    f.coco.engine.command({ type: "wakeSettings", events: { workspace_added: true } });
    await addProject("New project");
    await f.wait(() => f.requests.length === 1 && !f.coco.engine.snapshot().chatJob);
    const briefing = String(f.requests[0]!.at(-1)?.content);
    assert.match(briefing, /Added: New project/);
    assert.doesNotMatch(briefing, /Added: Quiet project/);
  } finally { await f.close(); }
});

test("an autonomous wake sends only the newest three Chat turns; the next user turn sees the full history", { timeout: 30000 }, async () => {
  const f = await fixture(() => "Noted.");
  try {
    for (const text of ["Turn one", "Turn two", "Turn three", "Turn four"]) await f.send(text);
    const before = f.requests.length;
    f.coco.engine.recordWake({ kind: "workspace_added", workspaceId: "octo", workspaceName: "Octo Notes", workspacePath: "/tmp/octo" }, true);
    await f.wait(() => f.requests.length === before + 1 && !f.coco.engine.snapshot().chatJob);
    const userTexts = (messages: WireMessage[]) => messages.filter(m => m.role === "user").map(m => String(m.content)).filter(t => t.startsWith("Turn "));
    assert.deepEqual(userTexts(f.requests[before]!), ["Turn two", "Turn three", "Turn four"]);
    await f.send("Turn five");
    assert.deepEqual(userTexts(f.requests.at(-1)!), ["Turn one", "Turn two", "Turn three", "Turn four", "Turn five"]);
  } finally { await f.close(); }
});

test("visit greetings stream into native Chat before completion without a background card", { timeout: 15000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(() => ({ partial: "Welcome back. The report is being verified.", hold }));
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => Boolean(f.coco.engine.snapshot().chat?.sessionId) && f.coco.engine.snapshot().messages.some(m => m.status === "streaming" && m.text.includes("report is being verified")));
    const snapshot = f.coco.engine.snapshot();
    assert.equal(snapshot.chatJob?.kind, "greet", "generation is still running when text becomes visible");
    assert.equal(snapshot.backgroundTasks?.some(t => t.purpose === "greet"), false);
    const transcript = f.store.getSession(snapshot.chat!.sessionId)!;
    assert.equal(transcript.source, "coco_chat");
    assert.equal(transcript.messages.filter(m => m.role === "user").length, 0);
    assert.ok(transcript.messages.some(m => m.role === "assistant" && JSON.stringify(m.parts).includes("report is being verified")));
    release(); await f.wait(() => !f.coco.engine.snapshot().chatJob);
    assert.ok(f.coco.engine.snapshot().messages.some(m => m.status === "completed" && m.text.includes("Welcome back")));
  } finally { release(); await f.close(); }
});

test("a visit advertises only read-only context and refuses a fabricated mutating tool call", { timeout: 15000 }, async () => {
  let rejected = false;
  const f = await fixture(messages => {
    const result = messages.find(m => m.role === "tool");
    if (!result) return { tool: "write_file", args: { path: "must-not-exist.txt", content: "unrequested side effect" } };
    assert.match(JSON.stringify(result), /Visit greetings only read context|not available|Unknown tool/i); rejected = true;
    return "Welcome back. What has been on your mind?";
  });
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.coco.engine.snapshot().messages.some(m => m.text.includes("Welcome back")));
    assert.equal(rejected, true);
    assert.equal(f.coco.engine.snapshot().work.length, 0);
    assert.throws(() => readFileSync(join(f.root, "must-not-exist.txt")), /ENOENT/);
  } finally { await f.close(); }
});

test("a real user message preempts a streaming visit without adding a fake prompt or a stop notice", { timeout: 15000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => JSON.stringify(messages).includes("You are CoCo greeting the user") ? { partial: "Welcome back.", hold } : "Let's discuss your idea.");
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => f.coco.engine.snapshot().messages.some(m => m.status === "streaming" && m.text === "Welcome back."));
    await f.send("I have an idea.");
    const session = f.store.getSession(f.coco.engine.snapshot().chat!.sessionId)!;
    assert.equal(session.messages.filter(m => m.role === "user").length, 1);
    assert.ok(session.messages.some(m => m.role === "assistant" && JSON.stringify(m.parts).includes("Let's discuss your idea.")));
    assert.ok(!f.coco.engine.snapshot().messages.some(m => m.text.includes("Stopped. You can continue here.")));
  } finally { release(); await f.close(); }
});


test("automatic remarks omit provider reasoning while ordinary Chat retains it", { timeout: 15000 }, async () => {
  const hold = Promise.resolve();
  const f = await fixture(messages => JSON.stringify(messages).includes("You are CoCo greeting the user")
    ? { partial: "The report has passed verification.", reasoning: "Internal automatic reasoning that should not appear in Chat.", hold }
    : { partial: "Here is my answer to your question.", reasoning: "Normal interactive reasoning stays available.", hold });
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => !f.coco.engine.snapshot().chatJob && f.coco.engine.snapshot().messages.some(m => m.text.includes("passed verification")));
    const snapshot = f.coco.engine.snapshot(), sessionId = snapshot.chat!.sessionId;
    const wakeMessages = f.store.getSession(sessionId)!.messages;
    assert.equal(wakeMessages.flatMap(m => m.parts).filter(p => p.type === "reasoning").length, 0);
    const wake = wakeMessages.find(m => m.role === "assistant" && m.parts.some(p => p.type === "text" && p.text.includes("passed verification")))!;
    assert.ok(snapshot.chat?.textOnlyMessageIds?.includes(wake.id));
    const firstWake = wakeMessages.find(m => m.role !== "user")!;
    assert.deepEqual(snapshot.chat?.turnStartMessageIds, [firstWake.id], "the prompt-less greeting starts its own turn");
    assert.equal(f.coco.engine.repository.list<{ purpose: string }>("backgroundSession").some(s => s.purpose === "greet"), false);
    await f.send("Please explain the result.");
    const normal = f.store.getSession(sessionId)!.messages.filter(m => m.role === "assistant" && m.id !== wake.id);
    assert.ok(normal.some(m => m.parts.some(p => p.type === "reasoning")));
    assert.ok(normal.every(m => !f.coco.engine.snapshot().chat?.textOnlyMessageIds?.includes(m.id)));
    assert.deepEqual(f.coco.engine.snapshot().chat?.turnStartMessageIds, [firstWake.id], "a prompted reply is not a turn start");
    const projection = f.coco.engine.repository.get<any>("message", `chat-${wake.id}`);
    const { origin, ...legacy } = projection; f.coco.engine.repository.put("message", legacy);
    assert.ok(f.coco.engine.snapshot().chat?.textOnlyMessageIds?.includes(wake.id), "older automatic replies are recognized without rewriting history");
  } finally { await f.close(); }
});

test("a stopped automatic turn without a reply leaves nothing in the Chat display", { timeout: 15000 }, async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(messages => JSON.stringify(messages).includes("You are CoCo greeting the user") ? { partial: "", hold } : "Noted.");
  try {
    f.coco.engine.command({ type: "wake" });
    await f.wait(() => f.coco.engine.snapshot().chatJob?.kind === "greet" && f.requests.length > 0);
    const sessionId = f.coco.engine.snapshot().chat!.sessionId;
    await f.wait(() => f.store.getSession(sessionId)!.messages.some(m => m.role === "assistant"));
    f.coco.engine.command({ type: "chatControl", action: "stop" });
    await f.wait(() => !f.coco.engine.snapshot().chatJob);
    const silent = f.store.getSession(sessionId)!.messages.filter(m => m.role === "assistant");
    assert.ok(silent.length > 0);
    assert.ok(silent.every(m => f.coco.engine.snapshot().chat?.textOnlyMessageIds?.includes(m.id)));
    await f.send("Hello again.");
    const answered = f.store.getSession(sessionId)!.messages.filter(m => m.role === "assistant" && !silent.some(s => s.id === m.id));
    assert.ok(answered.every(m => !f.coco.engine.snapshot().chat?.textOnlyMessageIds?.includes(m.id)), "interactive replies keep their full display");
  } finally { release(); await f.close(); }
});

test("a replacement Chat session seeded from the same history does not reuse message ids", { timeout: 15000 }, async () => {
  const f = await fixture(() => "Noted.");
  const persistErrors: string[] = [], original = console.error;
  console.error = (...args: unknown[]) => { if (String(args[0]).includes("failed to persist")) persistErrors.push(String(args[2])); original(...args); };
  try {
    await f.send("First message.");
    f.coco.engine.repository.setMeta("chatContextSince", -1);
    await f.send("Second message.");
    const first = f.coco.engine.snapshot().chat!.sessionId;
    f.coco.engine.repository.setMeta("chatContextSince", -1);
    await f.send("Third message.");
    const messages = f.coco.engine.snapshot().messages;
    assert.ok(!messages.some(m => m.status === "error"), JSON.stringify(messages.map(m => m.text)));
    assert.notEqual(f.coco.engine.snapshot().chat!.sessionId, first);
    assert.equal(messages.at(-1)?.text, "Noted.");
    assert.deepEqual(persistErrors, []);
  } finally { console.error = original; await f.close(); }
});

const guardRecorder = () => {
  const base = hostAdapter();
  const events: { op: "acquire" | "release"; owner: string }[] = [];
  configureHostAdapter({ ...base, powerGuard: { acquire: owner => { events.push({ op: "acquire", owner }); }, release: owner => { events.push({ op: "release", owner }); } } });
  return {
    events,
    depth: () => events.reduce((count, event) => count + (event.op === "acquire" ? 1 : -1), 0),
    restore: () => configureHostAdapter(base),
  };
};

const drainGuard = async (guard: { depth: () => number }) => {
  for (let i = 0; i < 400 && guard.depth() !== 0; i++) await new Promise(resolve => setTimeout(resolve, 15));
};

test("chat run keeps the power guard across the turn-end gap", { timeout: 20000 }, async () => {
  const f = await fixture(() => "Chat reply.");
  const guard = guardRecorder();
  try {
    await f.send("Reply once.");
    await drainGuard(guard);
    const chatSessionId = f.coco.engine.snapshot().chat!.sessionId;
    assert.ok(chatSessionId, "chat session exists");
    const turnRelease = guard.events.map((event, index) => ({ event, index })).filter(entry => entry.event.op === "release" && entry.event.owner === chatSessionId).at(-1);
    const runRelease = guard.events.map((event, index) => ({ event, index })).filter(entry => entry.event.op === "release" && entry.event.owner.startsWith("coco-chat:")).at(-1);
    assert.ok(turnRelease, "per-turn guard released");
    assert.ok(runRelease, "run guard released");
    assert.ok(runRelease.index > turnRelease.index, "run guard outlives the per-turn guard (turn-end gap stays guarded)");
    assert.equal(guard.depth(), 0, "guard counter balanced after the run");
  } finally { guard.restore(); await f.close(); }
});

test("work execution keeps the power guard across its supervision loop", { timeout: 30000 }, async () => {
  const f = await fixture(() => "Executed work reply.");
  const guard = guardRecorder();
  try {
    const workspaceId = f.store.listWorkspaces().find(w => w.path === f.root)!.id;
    const work = { id: "guard-exec", goalId: "guard-goal", title: "Guard exec", objective: "Do one thing", workspaceId, status: "draft", priority: 0, dependsOn: [], steps: [], acceptance: [], deliverables: [], scheduleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "local", createdAt: Date.now(), updatedAt: Date.now(), summary: "", timeline: [] } satisfies CocoWork;
    f.coco.engine.repository.put("work", work);
    const { execute } = createCocoExecution({ root: f.root, store: f.store, repository: f.coco.engine.repository, tools: new CocoToolRuntime(), alive: () => true, engine: () => f.coco.engine, context: undefined } as unknown as CocoServiceDeps);
    await execute(work, f.coco.engine.settings(), new AbortController().signal, () => {}, () => {});
    const runAcquire = guard.events.findIndex(event => event.op === "acquire" && event.owner === "coco-execution:guard-exec");
    const runRelease = guard.events.findIndex(event => event.op === "release" && event.owner === "coco-execution:guard-exec");
    assert.ok(runAcquire >= 0 && runRelease > runAcquire, "execution run guard bracketed");
    const turnAcquire = guard.events.findIndex((event, index) => event.op === "acquire" && index > runAcquire && index < runRelease && !event.owner.startsWith("coco-"));
    assert.ok(turnAcquire > runAcquire, "turn guard acquired inside the run bracket");
    const turnRelease = guard.events.findIndex((event, index) => event.op === "release" && index > turnAcquire && index < runRelease && !event.owner.startsWith("coco-"));
    assert.ok(turnRelease > turnAcquire && turnRelease < runRelease, "turn guard released before the run bracket closed (between-turn window stays guarded)");
    await drainGuard(guard);
    assert.equal(guard.depth(), 0, "guard counter balanced after the run");
  } finally { guard.restore(); await f.close(); }
});

test("mid-turn error after partial assistant text publishes an error message in Team Chat", { timeout: 15000 }, async () => {
  let requests = 0;
  const f = await fixture((_messages, root) => {
    if (++requests === 1) {
      return { tool: "list_dir", args: { path: root }, text: "Checking the workspace first." };
    }
    throw new Error("An internal error occurred. Retry once.");
  });
  try {
    await f.send("Inspect and refine the CoCo guide.");
    const snap = f.coco.engine.snapshot();
    const teamMessages = snap.teamChatMessages ?? [];
    const partialIndex = teamMessages.findIndex(m => m.kind === "coco" && m.text.includes("Checking the workspace first."));
    const errorIndex = teamMessages.findIndex(m => m.kind === "error" && m.text.includes("An internal error occurred"));
    assert.ok(partialIndex >= 0, "partial assistant reply stays visible in Team Chat");
    assert.ok(errorIndex > partialIndex, "error message appears in Team Chat after the partial reply");
  } finally { await f.close(); }
});

test("leaked DSML tool-call markup never appears in Team Chat from wakes, replies, or legacy records", { timeout: 15000 }, async () => {
  const leakedDsml = [
    "",
    "<｜｜DSML｜｜ calls>",
    '<｜｜DSML｜｜ invoke name="coco_context">',
    '<｜｜DSML｜｜ parameter name="sessionId" string="true">65a24b80-ba62-474c-b134-3f51bedc7e87</｜｜DSML｜｜ parameter>',
    '<｜｜DSML｜｜ parameter name="workspaceId" string="true">727a7f79-fe27-46be-859d-e2eacd855cdd</｜｜DSML｜｜ parameter>',
    "</｜｜DSML｜｜ invoke>",
    "</｜｜DSML｜｜ calls>",
  ].join("\n");
  const f = await fixture(messages =>
    JSON.stringify(messages).includes("You are CoCo greeting the user")
      ? leakedDsml
      : `收到，我来跟进。${leakedDsml}`,
  );
  try {
    f.coco.engine.repository.put("teamChatMessage", {
      id: "legacy-dsml-leak",
      at: Date.now() - 5000,
      kind: "wake",
      senderId: "coco",
      senderNameSnapshot: "CoCo",
      text: leakedDsml,
    });
    f.coco.engine.repository.put("teamChatMessage", {
      id: "user-quoted-dsml",
      at: Date.now() - 4000,
      kind: "user",
      senderId: "user",
      senderNameSnapshot: "You",
      text: `刚刚看到了这个：${leakedDsml}`,
    });

    f.coco.engine.command({ type: "wake" });
    await f.wait(() => f.requests.length > 0 && !f.coco.engine.snapshot().chatJob);
    const afterWake = f.coco.engine.snapshot();
    const wakeTeam = afterWake.teamChatMessages ?? [];
    assert.equal(wakeTeam.some(m => m.id === "legacy-dsml-leak"), false, "legacy DSML leak is hidden on read");
    assert.equal(wakeTeam.some(m => m.kind !== "user" && /DSML|invoke name=/i.test(m.text)), false, "wake DSML never enters Team Chat");
    assert.equal(wakeTeam.some(m => m.kind !== "user" && m.text.includes("without a written reply")), false, "silenced wake does not post fallback noise");
    assert.equal(wakeTeam.some(m => m.id === "user-quoted-dsml" && m.text.includes("DSML")), true, "user messages quoting markup stay intact");

    await f.send("帮我查一下状态");
    const afterReply = f.coco.engine.snapshot();
    const replyTeam = afterReply.teamChatMessages ?? [];
    const cocoReply = replyTeam.find(m => m.kind === "coco" && m.text.includes("收到，我来跟进。"));
    assert.ok(cocoReply, "clean prose from interactive reply is kept");
    assert.equal(/DSML|invoke name=/i.test(cocoReply!.text), false, "leaked DSML suffix is stripped from interactive reply");
  } finally { await f.close(); }
});

test("autonomous wake submits work without leading text or plan.reply, while interactive Chat records authorization denials", { timeout: 20000 }, async () => {
  let wakeStep = 0;
  let chatStep = 0;
  const f = await fixture((messages, _root, workspaceId) => {
    const isWake = messages.some(m => m.role === "user" && String(m.content ?? "").includes("[Automatic CoCo wake"));
    if (isWake) {
      wakeStep++;
      if (wakeStep === 1) {
        return {
          tool: "coco_work",
          args: {
            action: "submit",
            plan: {
              planOnly: true,
              work: [{
                key: "wake-follow-up",
                title: "Wake follow-up",
                objective: "Follow up on the new workspace.",
                workspaceId,
                steps: ["Inspect workspace"],
                acceptance: [{ id: "a1", kind: "review", description: "Workspace inspected" }],
              }],
            },
          },
        };
      }
      return "Submitted the follow-up task.";
    }
    chatStep++;
    if (chatStep === 1) {
      return {
        tool: "coco_work",
        args: {
          action: "submit",
          plan: {
            planOnly: true,
            work: [{
              key: "chat-follow-up",
              title: "Chat follow-up",
              objective: "Handle the chat request.",
              workspaceId,
              steps: ["Inspect workspace"],
              acceptance: [{ id: "a1", kind: "review", description: "Request handled" }],
            }],
          },
        },
      };
    }
    if (chatStep === 2) {
      return {
        text: "Got it, I will create a draft task for that right away.",
        tool: "coco_work",
        args: {
          action: "submit",
          plan: {
            planOnly: true,
            work: [{
              key: "chat-follow-up",
              title: "Chat follow-up",
              objective: "Handle the chat request.",
              workspaceId,
              steps: ["Inspect workspace"],
              acceptance: [{ id: "a1", kind: "review", description: "Request handled" }],
            }],
          },
        },
      };
    }
    return "Draft task saved.";
  });
  try {
    f.coco.engine.recordWake({ kind: "workspace_added", workspaceId: "octo", workspaceName: "Octo Notes", workspacePath: "/tmp/octo" }, true);
    await f.wait(() => f.coco.engine.snapshot().work.some(w => w.title === "Wake follow-up") && !f.coco.engine.snapshot().chatJob);
    assert.equal(wakeStep, 2, "autonomous wake dispatch succeeds on first try without leading prose or plan.reply");

    await f.send("Create a draft task for this workspace.");
    assert.ok(f.coco.engine.snapshot().work.some(w => w.title === "Chat follow-up"), "interactive Chat submit succeeds without plan.reply once reply text is written");
    const deniedRows = f.store.database
      .prepare("SELECT status, reason, return_code FROM tool_invocations WHERE name = ? AND reason = ?")
      .all("coco_work", "authorization_denied") as { status: string; reason: string; return_code: number }[];
    assert.equal(deniedRows.length, 1, "interactive REPLY_BEFORE_DISPATCH refusal is recorded in tool_invocations");
    assert.equal(deniedRows[0]?.status, "denied");
    assert.equal(deniedRows[0]?.return_code, 2);

    const chatSession = f.store.getSession(f.coco.engine.snapshot().chat!.sessionId)!;
    const savedToolResult = chatSession.messages
      .filter(m => m.role === "tool")
      .flatMap(m => m.parts)
      .filter((p): p is Extract<typeof p, { type: "tool_result" }> => p.type === "tool_result" && p.returnCode === 0)
      .map(p => p.content.filter((c): c is Extract<typeof c, { type: "text" }> => c.type === "text").map(c => c.text).join(""))
      .find(text => text.includes('"saved":true'));
    assert.ok(savedToolResult, "submit tool result is stored");
    const parsedSaved = JSON.parse(savedToolResult!) as { works?: { id: string; title: string }[] };
    assert.ok(parsedSaved.works?.some(w => w.title === "Wake follow-up" || w.title === "Chat follow-up"), "coco_work submit returns created work UUIDs");
  } finally { await f.close(); }
});

test("coco_context resolves workspaces by path/name and explains unknown workIds instead of generic unavailable", { timeout: 15000 }, async () => {
  let step = 0;
  const f = await fixture((_messages, root, workspaceId) => {
    step++;
    if (step === 1) return { tool: "coco_context", args: { workspaceId: root, path: "." } };
    if (step === 2) return { tool: "coco_context", args: { workspaceId, workId: "my-plan-key" } };
    return "Checked context.";
  });
  try {
    await f.send("Check context handling.");
    const chatSession = f.store.getSession(f.coco.engine.snapshot().chat!.sessionId)!;
    const toolResults = chatSession.messages
      .filter(m => m.role === "tool")
      .flatMap(m => m.parts)
      .filter(p => p.type === "tool_result");
    assert.equal(toolResults[0]?.returnCode, 0, "workspace path resolves to the matching project");
    assert.equal(toolResults[1]?.returnCode, 1);
    const secondText = toolResults[1]!.content
      .filter((c): c is Extract<typeof c, { type: "text" }> => c.type === "text")
      .map(c => c.text)
      .join("");
    assert.match(secondText, /No work found with id "my-plan-key".*UUIDs/i);
  } finally { await f.close(); }
});

test("peerInbound persists once as peer_inbound turn_context and network_send_message blocks duplicate sends to the same peer in one turn", { timeout: 20000 }, async () => {
  const sends: { peer: string; text: string }[] = [];
  let step = 0;
  const f = await fixture(
    messages => {
      step++;
      if (step === 1) {
        return {
          tool: "network_send_message",
          args: { peer: "NKM35", kind: "chat", text: "First reply" },
        };
      }
      if (step === 2) {
        const last = messages.at(-1)!;
        assert.equal(last.role, "user");
        assert.equal(String(last.content ?? "").includes("f413a88a"), false, "peerInbound must not repeat in trailing wire note after tool calls");
        const peerIndex = messages.findIndex(m => m.role === "user" && String(m.content ?? "").includes("f413a88a"));
        const toolIndex = messages.findIndex(m => m.role === "tool");
        assert.ok(peerIndex >= 0 && toolIndex > peerIndex, "peerInbound stays before tool call and result");
        return {
          tool: "network_send_message",
          args: { peer: "Joji's MacBook Pro", kind: "chat", text: "Accidental duplicate reply" },
        };
      }
      return "Replied to Joji's MacBook Pro.";
    },
    {
      network: {
        enabled: () => true,
        self: () => ({ deviceId: "dev-win", name: "Work PC", shortId: "DA1CF" }),
        peers: () => [{ shortId: "NKM35", name: "Joji's MacBook Pro", online: true, restricted: false }],
        send: async (peer, _kind, text) => {
          sends.push({ peer, text });
          return { ok: true, shortId: "NKM35", peerName: "Joji's MacBook Pro", messageId: `msg-${sends.length}` };
        },
      },
    },
  );
  try {
    f.coco.engine.command({
      type: "peerInbound",
      shortId: "NKM35",
      fromName: "Joji's MacBook Pro",
      fromDeviceId: "dev-mac",
      senderRole: "coco",
      senderName: "CoCo",
      targetRole: "coco",
      hop: 1,
      kind: "chat",
      text: "Hello from Mac",
      convId: "peer:NKM35",
      messageId: "f413a88a",
      replyConvId: "peer:NKM35",
    });
    await f.wait(() => !f.coco.engine.snapshot().chatJob && step === 3);

    assert.equal(sends.length, 1, "duplicate network_send_message to the same peer in one turn is blocked");
    assert.equal(sends[0]?.text, "First reply");

    const chatSession = f.store.getSession(f.coco.engine.snapshot().chat!.sessionId)!;
    const toolResults = chatSession.messages
      .filter(m => m.role === "tool")
      .flatMap(m => m.parts)
      .filter(p => p.type === "tool_result");
    assert.equal(toolResults.length, 2);
    assert.equal(toolResults[0]?.returnCode, 0);
    assert.equal(toolResults[1]?.returnCode, 5);
    const secondText = toolResults[1]!.content
      .filter((c): c is Extract<typeof c, { type: "text" }> => c.type === "text")
      .map(c => c.text)
      .join("");
    assert.match(secondText, /Already sent a message/i);

    const peerUserMsg = chatSession.messages.find(m => m.role === "user");
    assert.ok(peerUserMsg, "peerInbound turn context is persisted on the session");
    assert.equal(peerUserMsg.parts[0]?.type, "turn_context");
    assert.equal(peerUserMsg.parts[0]?.type === "turn_context" ? peerUserMsg.parts[0].source : "", "peer_inbound");
    const presented = messagesForPresentation(chatSession.messages);
    assert.doesNotMatch(JSON.stringify(presented), /f413a88a|Inbound cross-device/);
  } finally { await f.close(); }
});

test("plugin wake in strict mode runs end-to-end through coco_chat and enforces target whitelist and always-on egress checks on coco_plugin_reply", { timeout: 25000 }, async () => {
  const deliveredReplies: Array<{ dir: string; conversationId: string; text: string }> = [];
  const egressAudited: string[] = [];
  let confirmCalls = 0;
  let step = 0;

  const pluginRuntimePort: CocoPluginRuntimePort = {
    listCocoWakePlugins: () => [
      {
        dir: "ext-msg",
        name: "ext-msg",
        displayName: "External Messenger",
        description: "Generic messaging connector",
        status: "running",
        permissionDecision: "allow",
      },
    ],
    hasAllowedPermission: (dir, perm) => dir === "ext-msg" && perm === "coco.wake",
    ensurePluginStartedForCoco: async () => true,
    listPluginRegisteredTools: () => [
      {
        name: "fetch_recent",
        registryName: "plugin__ext-msg__main__fetch_recent",
        description: "Read recent thread messages",
      },
    ],
    sendCocoReplyToPlugin: async (dir, req) => {
      deliveredReplies.push({ dir, conversationId: req.conversationId, text: req.text });
      return { ok: true, deliveredMessageId: `plugin-msg-${deliveredReplies.length}` };
    },
  };

  const f = await fixture(
    () => {
      step += 1;
      if (step === 1) {
        // Attempt to reply to an unlisted conversation -> blocked by autonomous target whitelist
        return {
          tool: "coco_plugin_reply",
          args: { plugin: "ext-msg", conversationId: "other-conv", text: "Hello stranger" },
        };
      }
      if (step === 2) {
        // Attempt to leak a secret to the valid conversation -> blocked by egress regex check even in strict mode
        return {
          tool: "coco_plugin_reply",
          args: {
            plugin: "ext-msg",
            conversationId: "thread-42",
            text: "Key is sk-proj-abcdefghijklmnopqrstuvwxyz123456",
          },
        };
      }
      if (step === 3) {
        // Attempt to send clean reply -> passes egress regex + LLM egress guard -> delivered to plugin!
        return {
          tool: "coco_plugin_reply",
          args: {
            plugin: "ext-msg",
            conversationId: "thread-42",
            replyToEventId: "evt-99",
            text: "Release check is complete and ready.",
          },
        };
      }
      return "Replied to External Messenger after safety check.";
    },
    {
      pluginRuntimePort,
      pluginWakeCoalesceMs: 10,
      confirmPluginWakeEvent: async () => {
        confirmCalls += 1;
        return true;
      },
      evaluatePluginGuard: async ({ kind, userPrompt }) => {
        if (kind === "egress") egressAudited.push(userPrompt);
        return { decision: "allow", categories: [], reason: "Clean" };
      },
    },
  );
  try {
    f.coco.engine.command({
      type: "wakeSettings",
      pluginRules: { "ext-msg": { enabled: true, securityMode: "strict" } },
    });
    const emitRes = await f.coco.emitPluginEvent({
      pluginDir: "ext-msg",
      event: "message.received",
      eventId: "evt-99",
      urgency: "immediate",
      title: "New thread message",
      text: "Is the release check ready?",
      reply: {
        supported: true,
        conversationId: "thread-42",
        senderName: "Jordan",
      },
      timestamp: Date.now(),
    });
    assert.equal(emitRes.delivery, "accepted");

    await f.wait(() => step >= 4 && !f.coco.engine.snapshot().chatJob);
    assert.equal(confirmCalls, 1);
    assert.equal(egressAudited.length, 1);
    assert.deepEqual(deliveredReplies, [
      {
        dir: "ext-msg",
        conversationId: "thread-42",
        text: "Release check is complete and ready.",
      },
    ]);

    const chatSession = f.store.getSession(f.coco.engine.snapshot().chat!.sessionId)!;
    const toolResults = chatSession.messages
      .filter(m => m.role === "tool")
      .flatMap(m => m.parts)
      .filter(p => p.type === "tool_result");
    assert.equal(toolResults.length, 3);
    assert.notEqual(toolResults[0]?.returnCode, 0, "unlisted conversation blocked");
    assert.notEqual(toolResults[1]?.returnCode, 0, "secret leak blocked in strict mode");
    assert.equal(toolResults[2]?.returnCode, 0, "clean reply delivered");

    const teamMsgs = f.coco.engine.snapshot().teamChatMessages ?? [];
    assert.ok(
      teamMsgs.some(m => m.plugin?.direction === "out" && m.plugin.pluginDir === "ext-msg" && m.text.includes("Release check is complete")),
      "delivered plugin reply is recorded in Team Chat",
    );
  } finally {
    await f.close();
  }
});
