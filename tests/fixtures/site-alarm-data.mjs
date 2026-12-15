// Pass the same epoch milliseconds as Context::Now to exercise both edges of the seven-day window.
export function seedSiteAlarms(db, now) {
  const siteId = 'site-hq';
  const start = now - 7 * 86400000;
  db.exec(`
    CREATE TABLE V_TENANT(REL_TENANT_ID TEXT PRIMARY KEY, TENANT_NAME TEXT);
    CREATE TABLE V_SITE(SITE_ID TEXT PRIMARY KEY, NAME TEXT, TENANT_ID TEXT, SITE_TYPE TEXT, ALIAS TEXT);
    CREATE TABLE T_CURRENT_ALARM(
      CSN INTEGER PRIMARY KEY, ALARMNAME TEXT, MENAME TEXT, MONAME TEXT, SEVERITY INTEGER,
      ACKED INTEGER, CLEARED INTEGER, OCCURUTC INTEGER, LATESTOCCURUTC INTEGER, MECATEGORY TEXT,
      LOCATION TEXT, PROBABLECAUSE TEXT, MEDN TEXT, TENANTID TEXT, TENANT TEXT, STREXT13 TEXT, MOI TEXT
    );
    CREATE TABLE EntNetworkElementView(
      id TEXT PRIMARY KEY, name TEXT, ipAddress TEXT, sn TEXT, productName TEXT, unifiedStatus TEXT,
      manufacturer TEXT, classification TEXT, productModel TEXT, subClassName TEXT,
      tenantId TEXT, projectId TEXT, refParentSubnet TEXT, parentResId TEXT
    );
    CREATE TABLE EnterpriseNetworkLTP(
      id TEXT PRIMARY KEY, refParentNE TEXT, name TEXT, portIndex TEXT, operState TEXT,
      adminState TEXT, derivedOccupied INTEGER, interfaceType TEXT, ipAddress TEXT,
      ifPhysAddress TEXT, bandwidth REAL, duplexMode TEXT, alias TEXT, tenantId TEXT
    );
    CREATE TABLE EnterprisePhysicalLink(
      id TEXT PRIMARY KEY, name TEXT, linkStatus INTEGER, linkType INTEGER, direction TEXT, speed TEXT,
      aNeResId TEXT, aNeName TEXT, aPortDn TEXT, aPortName TEXT, aNeIp TEXT,
      zNeResId TEXT, zNeName TEXT, zPortDn TEXT, zPortName TEXT, zNeIp TEXT, tenantId TEXT
    );
    CREATE TABLE EnterpriseOpticalModule(id TEXT PRIMARY KEY, neResId TEXT, ifName TEXT, vendorSn TEXT);
    INSERT INTO V_TENANT VALUES ('t1','澄川公司'), ('t2','远山公司');
    INSERT INTO V_SITE(SITE_ID,NAME,TENANT_ID) VALUES
      ('site-hq','江州总部','t1'), ('site-park','江州智造园区','t2'), ('site-other','江州总部','t2');
    INSERT INTO EntNetworkElementView(id,name,ipAddress,tenantId,projectId,unifiedStatus) VALUES
      ('acc','Acc-SW-01','192.0.2.1','t1','site-hq','2'),
      ('core','Core-SW-01','192.0.2.2','t1','site-hq','0');
    INSERT INTO EnterpriseNetworkLTP(id,refParentNE,name,portIndex) VALUES
      ('acc-port','acc','GigabitEthernet0/0/1','1'), ('core-port','core','GigabitEthernet0/0/1','1');
    INSERT INTO EnterprisePhysicalLink(id,name,linkStatus,aNeResId,aNeName,aPortDn,aPortName,
      zNeResId,zNeName,zPortDn,zPortName) VALUES
      ('link-151','EnterprisePhysicalLink-151',2,'core','Core-SW-01','core-port','GigabitEthernet0/0/1',
       'acc','Acc-SW-01','acc-port','GigabitEthernet0/0/1');
    UPDATE EnterpriseNetworkLTP SET tenantId='t1';
    UPDATE EnterprisePhysicalLink SET tenantId='t1';
  `);
  // The IC device lookup spans all published device kinds, even when only two switches exist.
  for (const table of ['PhysicalServerView', 'HuaweiStorageDevice', 'EntPonElement', 'FCSwitchDevice', 'EntCollaborationElement']) {
    db.exec(`CREATE TABLE ${table} AS SELECT * FROM EntNetworkElementView WHERE 0`);
  }

  const insert = db.prepare(`INSERT INTO T_CURRENT_ALARM(
    CSN, ALARMNAME, SEVERITY, ACKED, CLEARED, OCCURUTC, LATESTOCCURUTC, STREXT13, TENANTID, TENANT
  ) VALUES (?, ?, 2, 0, ?, ?, ?, ?, ?, ?)`);
  const expectedIds = Array.from({ length: 239 }, (_, i) => 8611 - i);
  for (const [i, id] of expectedIds.entries()) {
    // Rows 25 and 26 share a timestamp. CSN descending must break the tie across pages.
    const minutesAgo = i === 25 ? 25 : i + 1;
    const at = i === expectedIds.length - 1 ? start : now - minutesAgo * 60000;
    // Some rows match only through the site tenant. All contribute, including cleared events.
    insert.run(id, i ? '端口异常-' + id : '链路质量下降', i % 2, at, at, siteId, 't1', i % 3 ? '澄川公司' : null);
  }
  db.exec(`UPDATE T_CURRENT_ALARM SET MENAME='Acc-SW-01', MONAME='GigabitEthernet0/0/1',
    MEDN='acc', MECATEGORY='NetworkElement', LOCATION='江州总部', MOI='Port ID=1', PROBABLECAUSE='Port ID=1' WHERE CSN=8611`);

  // A second ranked site matches only through the alarm tenant.
  for (let i = 0; i < 37; i++) {
    const at = now - (i + 1) * 3600000;
    insert.run(9100 + i, '园区告警', 0, at, at, 'site-park', 't1', '澄川公司');
  }
  insert.run(9201, '早于左边界', 0, start - 1, now - 1, siteId, 't1', '澄川公司');
  insert.run(9202, '恰在右边界', 0, now, now, siteId, 't1', '澄川公司');
  insert.run(9203, '同名站点其他租户', 0, now - 1, now - 1, 'site-other', 't2', '远山公司');
  insert.run(9204, '站点未关联', 0, now - 1, now - 1, null, 't1', '澄川公司');
  return { siteId, expectedIds };
}
