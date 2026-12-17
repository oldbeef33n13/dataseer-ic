// Exercise the checked DARI plans and their worker replay against isolated IC rows.
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createIntegration } from '../vendors/dari/packages/dari-model/src/dari-integration.ts';
import { parts } from '../vendors/dari/packages/dari-model/src/entity-catalog.ts';
import { deviceTopologyLinks, topologyQuery } from '../vendors/dari/packages/dari-model/src/topology-profiles.ts';

const model=process.argv[2]||'vendors/lab-ontology/dist/ic-model.wasm';
const tmp=mkdtempSync(join(tmpdir(),'ic-topology-'));
const database=join(tmp,'topology.sqlite');
const db=new DatabaseSync(database);
let backend,replay;
try {
  db.exec(`
    CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE PhysicalServerView(id TEXT PRIMARY KEY,name TEXT,oriResId TEXT);
    CREATE TABLE EntPonElement(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE EntTerminalElement(resId TEXT PRIMARY KEY,name TEXT,status INTEGER,ip TEXT,ipv6 TEXT,mac TEXT,
      osName TEXT,vendor TEXT,model TEXT,serialNumber TEXT,accessIfName TEXT,accessDeviceId TEXT,vlanId INTEGER);
    CREATE TABLE HuaweiStorageDevice(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE FCSwitchDevice(id TEXT PRIMARY KEY,name TEXT);
    CREATE TABLE EnterpriseNetworkLTP(id TEXT PRIMARY KEY,refParentNE TEXT,name TEXT,portIndex TEXT,operState TEXT,
      adminState TEXT,derivedOccupied INTEGER,interfaceType TEXT,ipAddress TEXT,ifPhysAddress TEXT,bandwidth REAL,
      duplexMode TEXT,alias TEXT);
    CREATE TABLE EnterprisePhysicalLink(id TEXT PRIMARY KEY,name TEXT,linkStatus INTEGER,linkType INTEGER,
      direction TEXT,speed TEXT,aNeResId TEXT,aNeName TEXT,aPortDn TEXT,aPortName TEXT,aNeIp TEXT,
      zNeResId TEXT,zNeName TEXT,zPortDn TEXT,zPortName TEXT,zNeIp TEXT);
    CREATE TABLE EnterpriseFrame(frameDn TEXT PRIMARY KEY,name TEXT,refParentNE TEXT,adminState INTEGER,
      unifiedRunningStatus INTEGER,manufacturer TEXT,softVersion TEXT,remark TEXT);
    CREATE TABLE EnterpriseSlot(id TEXT PRIMARY KEY,name TEXT,frameNativeId TEXT,refParentNE TEXT,adminstatus INTEGER,
      unifiedHealthStatus INTEGER,manufacturer TEXT,productModel TEXT,productName TEXT,functionType TEXT,
      isDaughterCard INTEGER,softVersion TEXT,hardVersion TEXT,sn TEXT);
    CREATE TABLE EnterpriseOpticalModule(id TEXT PRIMARY KEY,neResId TEXT,ifName TEXT,vendorName TEXT,
      vendorPn TEXT,vendorSn TEXT,version TEXT);
    CREATE TABLE PhysicalServerPort(id TEXT PRIMARY KEY,name TEXT,parentResId TEXT,portType TEXT,linkStatus TEXT,macAddress TEXT);
    CREATE TABLE PhysicalServerOpticalModule(id TEXT PRIMARY KEY,ifName TEXT,neResId TEXT,vendorName TEXT,
      serialNumber TEXT,partNumber TEXT,transType TEXT,channelNum INTEGER,operStatus TEXT,adminStatus TEXT);
    CREATE TABLE SYS_StoragePort(id TEXT PRIMARY KEY,name TEXT,parentResId TEXT,portType TEXT,healthStatus INTEGER,
      runningStatus INTEGER,connectStatus INTEGER,location TEXT,ipAddress TEXT,mac TEXT,speed TEXT,maxSpeed TEXT,wwn TEXT);
    INSERT INTO EntNetworkElementView VALUES ('switch-1','同名交换机'),('switch-2','同名交换机'),('core','核心交换机');
    INSERT INTO EntPonElement VALUES ('pon-1','同名交换机');
    INSERT INTO EntTerminalElement(resId,name,accessDeviceId,ip) VALUES ('pc-network','办公终端','switch-1','192.0.2.1'),
      ('pc-pon','办公终端','pon-1','192.0.2.2'),('pc-missing',NULL,'missing','192.0.2.3');
    INSERT INTO EnterpriseNetworkLTP(id,refParentNE,name,portIndex,operState) VALUES
      ('edge-1','switch-1','GE1','1','active'),('edge-2','switch-2','GE1','1','inactive'),('peer','core','GE1','1','active');
    INSERT INTO EnterprisePhysicalLink(id,name,aNeResId,aNeName,aPortDn,aPortName,zNeResId,zNeName,zPortDn,zPortName,linkStatus) VALUES
      ('wire-a','同名链路','switch-1','同名交换机','edge-1','GE1','core','核心交换机','peer','GE1',2),
      ('wire-z','同名链路','core','核心交换机','peer','GE1','switch-2','同名交换机','edge-2','GE1',0),
      ('wire-missing','未建档','switch-1','同名交换机','edge-2','GE1',NULL,'核心交换机',NULL,'GE1',0);
    INSERT INTO EnterpriseFrame(frameDn,name,refParentNE) VALUES ('frame-1','主机框','switch-1');
    INSERT INTO EnterpriseSlot(id,name,frameNativeId,refParentNE) VALUES ('slot-1','主控板','frame-1','switch-1');
    INSERT INTO EnterpriseOpticalModule(id,neResId,ifName,vendorSn) VALUES
      ('optic-1','switch-1','GE1','本端光模块'),('optic-2','switch-2','GE1','另一台光模块');
    INSERT INTO PhysicalServerView VALUES ('srv-1','主机','origin-1');
    INSERT INTO PhysicalServerPort(id,name,parentResId) VALUES ('sp-1','eth0','origin-1');
    INSERT INTO PhysicalServerOpticalModule(id,ifName,neResId) VALUES ('so-1','eth0','origin-1');
    INSERT INTO HuaweiStorageDevice VALUES ('array-1','存储一');
    INSERT INTO HuaweiStorageDevice VALUES ('fc-1','光纤交换机');
    INSERT INTO SYS_StoragePort(id,name,parentResId) VALUES ('dp-1','端口01','array-1'),('dp-2','端口01','fc-1');
  `);
  const insert=db.prepare('INSERT INTO EnterpriseNetworkLTP(id,refParentNE,name) VALUES (?,?,?)');
  for(let i=27;i>=2;i--)insert.run('port-'+i,'switch-1','接口');
  const components={
    serverFan:['PhysicalServerFan','slotId,unifiedHealthStatus,manufacturer,sn'],
    serverPower:['PhysicalServerPSU','slotId,unifiedHealthStatus,manufacturer,productModel,ratedPower'],
    memory:['PhysicalServerMemory','healthStatus,capacity,frequency,manufacturer,model'],
    serverDisk:['PhysicalServerDisk','unifiedHealthStatus,capacity,interfaceType,mediaType,manufacturer,model'],
    adapter:['PhysicalServerNetworkAdapter','healthState,cardManufacturer,cardModel,position,driverVersion'],
    processor:['PhysicalServerProcessor','operStatus,adminStatus,manufacturer,model,slotId'],
    battery:['SYS_BackupPower','healthStatus,runningStatus,location,firmwareVer'],
    chassis:['SYS_Chassis','healthStatus,unifiedRunningStatus,model,temperature'],
    controller:['SYS_Controller','healthStatus,runningStatus,role,location,model'],
    storageFan:['SYS_Fan','unifiedHealthStatus,runningStatus,location,slot,runLevel'],
    storagePower:['SYS_PowerSupply','unifiedHealthStatus,runningStatus,manufacturer,productModel,location'],
    storageDisk:['SYS_StorageDisk','unifiedHealthStatus,diskType,slotNumber,totalCapacity,vendor']
  };
  for(const {domain,parent} of parts){
    const [table,columns]=components[domain];
    db.exec(`CREATE TABLE ${table}(id TEXT PRIMARY KEY,name TEXT,parentResId TEXT,${columns})`);
    const add=db.prepare(`INSERT INTO ${table}(id,name,parentResId) VALUES (?,?,?)`);
    add.run(domain+'-1','同名部件',parent==='Server'?'origin-1':'array-1');
    add.run(domain+'-2','同名部件','unknown');
  }
  db.exec("UPDATE PhysicalServerMemory SET capacity=8192 WHERE id='memory-1'");
  backend=await createIntegration({model,database});
  const open=address=>topologyQuery(backend,address,false);
  const targets=(detail,domain)=>detail.links.filter(l=>l.target.domain===domain).map(l=>l.target.id);
  const list=(id,type,kind)=>deviceTopologyLinks(id,type).find(l=>l.target.kind===kind).target;
  const ports=list('switch-1','NetworkDevice','ports');
  const first=open(ports);
  const next=first.links.find(l=>l.target.domain==='topologyList').target;
  const last=open(next);
  assert.equal(next.offset,25);
  assert.equal(targets(first,'port').length,25);
  assert.equal(targets(last,'port').length,2);
  assert.equal(new Set([...targets(first,'port'),...targets(last,'port')]).size,27);
  assert.ok(!targets(first,'port').includes('edge-2'));
  const port={domain:'port',id:'edge-1'},link={domain:'link',id:'wire-a'};
  const local=open(port);
  assert.deepEqual(targets(local,'device'),['switch-1']);
  assert.deepEqual(targets(local,'optical'),['optic-1']);
  assert.deepEqual(targets(local,'link'),['wire-a']);
  assert.deepEqual(targets(open({domain:'optical',id:'optic-1'}),'port'),['edge-1']);
  const a=open(link),z=open({domain:'link',id:'wire-z'});
  assert.equal(a.title,z.title);
  assert.deepEqual(targets(a,'device'),['switch-1','core']);
  assert.deepEqual(targets(z,'device'),['core','switch-2']);
  assert.deepEqual(targets(a,'port'),['edge-1','peer']);
  assert.deepEqual(a.links.map(l=>a.fields[l.fieldIndex].label),['A 端设备','A 端端口','Z 端设备','Z 端端口']);
  assert.deepEqual(a.links.map(l=>a.fields[l.fieldIndex].value),['同名交换机','GE1','核心交换机','GE1']);
  assert.deepEqual(targets(z,'port'),['peer','edge-2']);
  assert.ok(a.fields.some(f=>f.value==='故障'));
  assert.deepEqual(targets(open({domain:'port',id:'peer'}),'link'),['wire-a','wire-z']);
  const missing=open({domain:'link',id:'wire-missing'});
  assert.deepEqual(targets(missing,'device'),['switch-1']);
  assert.deepEqual(targets(missing,'port'),[]);
  assert.deepEqual(targets(open({domain:'frame',id:'frame-1'}),'slot'),['slot-1']);
  const slot=open({domain:'slot',id:'slot-1'});
  assert.deepEqual(targets(slot,'frame'),['frame-1']);
  assert.deepEqual(targets(slot,'device'),['switch-1']);
  for(const [owner,kind,table,domain,id] of [
    ['srv-1','Server','serverPorts','serverPort','sp-1'],['srv-1','Server','serverOptics','serverOptical','so-1'],
    ['array-1','Storage','storagePorts','storagePort','dp-1'],['fc-1','Storage','storagePorts','storagePort','dp-2'],
    ['switch-1','NetworkDevice','networkTerminals','terminal','pc-network'],['pon-1','PonElement','ponTerminals','terminal','pc-pon'],
    ...parts.map(({domain,parent})=>[parent==='Server'?'srv-1':'array-1',parent,domain+'List',domain,domain+'-1'])
  ]){
    assert.deepEqual(targets(open(list(owner,kind,table)),domain),[id]);
    assert.deepEqual(targets(open({domain,id}),'device'),[owner]);
  }
  const unknown=open({domain:'terminal',id:'pc-missing'});
  assert.equal(unknown.title,'192.0.2.3');
  assert.deepEqual(targets(unknown,'device'),[]);
  const memory={domain:'memory',id:'memory-1'},ram=open(memory);
  assert.ok(ram.fields.some(f=>f.label==='容量'&&f.value));
  backend.bridge.startProofs();
  for(const addr of [port,link,next,memory])topologyQuery(backend,addr,true);
  replay=await createIntegration({database,proofs:structuredClone(backend.bridge.proofs())});
  backend.bridge.resetProofs();
  assert.deepEqual(topologyQuery(replay,link,false),a);
  assert.deepEqual(topologyQuery(replay,port,false),local);
  assert.deepEqual(topologyQuery(replay,next,false),last);
  assert.deepEqual(topologyQuery(replay,memory,false),ram);
  for(const addr of [{...link,id:'does-not-exist'},{...next,kind:'__proto__'},{...next,offset:1},
    {...next,offset:-25},{...port,query:'select 1'},{...port,id:'123") || True'}]) assert.throws(()=>open(addr));
  console.log('IC topology passed: 21 entity profiles, bidirectional links, duplicate names, missing endpoints, paging and proof replay');
} finally {
  await replay?.close();
  await backend?.close();
  db.close();
  unlinkSync(database);
  rmdirSync(tmp);
}
