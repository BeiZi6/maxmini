import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MaxminiHostStore } from '../src/db/host-store.js';
import { AgentRuntimeConfigService } from '../src/agent/runtime-config.js';
import { MagpieBridgeService } from '../src/magpie/magpie-bridge.js';
import { ModelCatalogService } from '../src/models/model-catalog-service.js';
import { clampEffort, resolveModelEffortCapability } from '../src/agent/decision-model-service.js';

function setup(t: TestContext) {
  const root = path.resolve('.tmp');
  fs.mkdirSync(root, {recursive:true});
  const dataDir = fs.mkdtempSync(path.join(root,'catalog-'));
  const hostStore = new MaxminiHostStore(dataDir);
  t.after(() => { hostStore.close(); fs.rmSync(dataDir,{recursive:true,force:true,maxRetries:3}); });
  let online = true;
  let ids = ['group/a','p/a','p/b'];
  const magpieBridge = new MagpieBridgeService({configDir:dataDir, endpointOverride:'http://127.0.0.1:32401',
    fetchImpl: async () => online ? Response.json({data:ids.map(id=>({id, supported_reasoning_levels:[{effort:'low'},{effort:'high'}], reasoning_levels:['low','high']}))}) : new Response(null,{status:503}) });
  const runtimeConfigService = new AgentRuntimeConfigService({hostStore,env:{}});
  const catalog = new ModelCatalogService({hostStore,dataDir,magpieBridge,runtimeConfigService,env:{}});
  return {catalog, magpieBridge, runtimeConfigService, dataDir, hostStore, offline:()=>{online=false;}, update:(list:string[])=>{ids=list;}};
}

test('05: Magpie object levels stay selectable and control the wire effort',async t=>{
  const {catalog,magpieBridge}=setup(t);
  await catalog.syncMagpie();
  const info=magpieBridge.getModelMetadata('group/a');
  assert.deepEqual(info?.reasoningLevels,['low','high']);
  assert.deepEqual(catalog.getCatalogSnapshot().models.find(m=>m.ref==='group/a')?.supportedEfforts,['low','high']);
  assert.equal(clampEffort('medium',resolveModelEffortCapability('group/a',info)),'high');
  assert.equal(clampEffort('minimal',resolveModelEffortCapability('g',{id:'g',displayName:'g',contextWindow:1234,reasoningLevels:['none','high']})),'high');
});

test('05: sync preserves opt-outs, marks removed choices and keeps the last good offline catalog',async t=>{
  const {catalog,offline,update}=setup(t);
  await catalog.syncMagpie();
  catalog.updateProviderEnabledModels('magpie-local',['p/a']);
  update(['group/a','p/b','p/c']);
  const refresh=await catalog.syncMagpie();
  assert.equal(refresh.addedCount,1);
  assert.deepEqual(refresh.catalog.providers[0]?.enabledModels,['p/a']);
  assert.deepEqual(refresh.catalog.providers[0]?.delistedModels,['p/a']);
  assert.ok(!refresh.catalog.models.some(m=>m.ref==='group/a' && m.enabled));
  assert.equal(catalog.resolveExecutionTarget('p/a'),null);
  offline();
  const down=await catalog.syncMagpie();
  assert.equal(down.catalog.magpieStatus.online,false);
  assert.equal(down.catalog.providers[0]?.pickedFromCount,3);
  assert.deepEqual(down.catalog.providers[0]?.enabledModels,['p/a']);
  assert.equal(down.catalog.groups.length,1);
});

test('04: discovery never overwrites an explicit keyless local endpoint',async t=>{
  const {magpieBridge,runtimeConfigService}=setup(t);
  runtimeConfigService.updateConfig({provider:'local-proxy',model:'manual',baseUrl:'http://127.0.0.1:32399/v1',allowKeylessLocalBaseUrl:true});
  const binding=await magpieBridge.probeAndBind({runtimeConfigService});
  assert.equal(binding.boundPrimaryModel,null);
  assert.equal(runtimeConfigService.getConfig().model,'manual');
  assert.equal((await magpieBridge.probeAndBind({runtimeConfigService,force:true})).boundPrimaryModel,'group/a');
});

test('13: model availability alone never grants a search binding, even with force', async t => {
  const {magpieBridge,hostStore,dataDir}=setup(t);
  const {SearchPluginRegistry}=await import('../src/search/search-registry.js');
  const searchRegistry=new SearchPluginRegistry({hostStore,dataDir});
  const r=await magpieBridge.probeAndBind({searchRegistry,force:true});
  assert.equal(r.status.online,true);
  assert.equal(r.status.mcpSearchReady,false);
  assert.equal(r.boundMcpSearch,false);
  assert.equal(searchRegistry.getConfig().localMcp.url,null);
});

test('13: bind only the dedicated Magpie web_search schema, no calls or inherited headers', async t => {
  const {hostStore,dataDir}=setup(t);
  const {SearchPluginRegistry}=await import('../src/search/search-registry.js');
  const searchRegistry=new SearchPluginRegistry({hostStore,dataDir});
  const endpoint='http://127.0.0.1:32129';
  const methods:string[]=[];
  let mode='ok';
  const bridge=new MagpieBridgeService({configDir:dataDir,endpointOverride:endpoint,fetchImpl:async (url,init)=>{
    if(String(url)===endpoint+'/v1/models') return Response.json({data:[{id:'local/a'}]});
    if(String(url)!==endpoint+'/mcp/magpie/web-search'||init?.redirect!=='error') return new Response(null,{status:404});
    const {id,method}=JSON.parse(String(init?.body));
    methods.push(method);
    if(mode==='denied') return new Response(null,{status:401});
    const tool={name:mode==='other'?'web_fetch':'web_search', inputSchema:{type:'object',properties:{query:{type:'string'}},required:mode==='invalid'?['query','scope']:['query']}};
    return Response.json({jsonrpc:'2.0',id,result:method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{tools:{}}}:{tools:[tool]}});
  }});
  searchRegistry.updateConfig({localMcp:{headersEnvVar:'MANUAL_MCP_HEADERS'}});
  const first=await bridge.probeAndBind({searchRegistry});
  assert.deepEqual(methods,['initialize','notifications/initialized','tools/list']);
  assert.equal(first.status.mcpSearchReady,true);
  assert.equal(first.boundMcpSearch,false);
  assert.equal(bridge.bindSearchIfUnset(searchRegistry,true),true);
  const cfg=searchRegistry.getConfig().localMcp;
  assert.equal(cfg.headersEnvVar,null);
  assert.equal(cfg.url,endpoint+'/mcp/magpie/web-search');
  assert.equal(cfg.toolName,'web_search');
  for(mode of ['other','invalid','denied']) {
    const s=await bridge.probe();
    assert.equal(s.online,true);
    assert.equal(s.mcpSearchReady,false);
    assert.equal(bridge.bindSearchIfUnset(searchRegistry,true),false);
  }
  assert.ok(!methods.includes('tools/call'));
});
