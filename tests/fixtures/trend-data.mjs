// 45 complete Shanghai days, 2026-10-31 through 2026-12-14, including weekends.
// Keep the inputs available so tests can check any bucket without reusing SQL.
export function seedTrends(db) {
  db.exec(`
    CREATE TABLE NetworkDeviceKPI(resId TEXT, tenantId TEXT, ts TEXT, cpuUsage REAL, memUsage REAL,
      projectId TEXT, deviceName TEXT, PRIMARY KEY(resId, tenantId, ts));
    CREATE TABLE V_TENANT(REL_TENANT_ID TEXT PRIMARY KEY, TENANT_NAME TEXT);
    CREATE TABLE V_SITE(SITE_ID TEXT PRIMARY KEY, NAME TEXT, TENANT_ID TEXT, SITE_TYPE TEXT, ALIAS TEXT);
    CREATE TABLE EntNetworkElementView(
      id TEXT PRIMARY KEY, name TEXT, ipAddress TEXT, sn TEXT, productName TEXT, unifiedStatus TEXT,
      manufacturer TEXT, classification TEXT, productModel TEXT, subClassName TEXT,
      tenantId TEXT, projectId TEXT, refParentSubnet TEXT, parentResId TEXT,
      location TEXT, version TEXT, neOsVersion TEXT
    );
    INSERT INTO V_TENANT VALUES ('T1','澄川公司'), ('T2','远山公司');
    INSERT INTO V_SITE(SITE_ID,NAME,TENANT_ID) VALUES ('S1','江州总部','T1');
  `);
  // The device profile checks identity across all supported device families.
  for (const table of ['PhysicalServerView', 'HuaweiStorageDevice', 'EntPonElement', 'FCSwitchDevice', 'EntCollaborationElement']) {
    db.exec(`CREATE TABLE ${table} AS SELECT * FROM EntNetworkElementView WHERE 0`);
  }
  const devices = ['Core-SW-01', 'Acc-SW-01', 'Acc-SW-02'];
  const register = db.prepare(`INSERT INTO EntNetworkElementView
    (id,name,ipAddress,tenantId,projectId,classification,location,unifiedStatus)
    VALUES (?,?,?,'T1','S1','LSW','江州总部','0')`);
  for (const [index, id] of devices.entries()) register.run(id, id, '192.0.2.' + (index + 1));

  const insert = db.prepare('INSERT INTO NetworkDeviceKPI VALUES (?,?,?,?,?,?,?)');
  const start = Date.parse('2026-10-31T00:00:00+08:00');
  const rows = [];
  const record = (id, tenant, ts, cpu, memory) => {
    insert.run(id, tenant, ts, cpu, memory, 'S1', id);
    rows.push({ id, tenant, ts, cpu, memory });
  };
  const round = n => Math.round(n * 10) / 10;
  const peak = (x, center, spread) => Math.exp(-(((x - center) / spread) ** 2));
  db.exec('BEGIN');
  try {
    for (let tick = 0; tick < 45 * 24; tick++) {
      const day = Math.floor(tick / 24), hour = tick % 24;
      const instant = minute => new Date(start + (tick * 60 + minute) * 60000).toISOString();
      // CPU load crests before lunch while memory peaks late in the day.
      const cpu = 30 + 9 * Math.sin(day * 0.66) + 24 * peak(hour, 11, 3) +
        14 * peak(hour, 16, 2) + 16 * peak(day, 40, 0.8);
      const memory = 50 + 6 * Math.sin(day * 0.5 + 1.2) + 18 * peak(hour, 18, 4) +
        13 * peak(day, 43, 1.2);
      for (const [i, id] of devices.entries()) {
        record(id, 'T1', instant(0),
          i === 1 && tick % 7 === 0 ? null : round(cpu + 6 - 5 * i),
          i === 2 && tick % 5 === 0 ? null : round(memory + 4 * i - 4));
      }
      // Extra readings distinguish a true daily mean from a mean of hourly means.
      if (hour >= 9 && hour < 14) record(devices[0], 'T1', instant(30), round(cpu + 10), round(memory - 2));
      // Same device and timestamp, outside the requested tenant.
      record(devices[0], 'T2', instant(0), 99, 99);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return rows;
}
