// Shared IC fixture. All timestamps are UTC, grouped by the Asia/Shanghai calendar.
export function seedDevices(db) {
  db.exec(`
    CREATE TABLE NetworkDeviceKPI(resId TEXT, tenantId TEXT, ts TEXT, cpuUsage REAL, memUsage REAL,
      projectId TEXT, deviceName TEXT, PRIMARY KEY(resId, tenantId, ts));
    CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY, name TEXT, tenantId TEXT, projectId TEXT, refParentSubnet TEXT, classification TEXT);
    CREATE TABLE V_SITE(SITE_ID TEXT PRIMARY KEY, NAME TEXT, TENANT_ID TEXT);
    INSERT INTO V_SITE VALUES ('S1','江州高新园区','T1'), ('S2','滨江园区','T1');
  `);
  const device = db.prepare('INSERT INTO EntNetworkElementView VALUES (?, ?, ?, ?, NULL, ?)');
  const sample = db.prepare('INSERT INTO NetworkDeviceKPI VALUES (?, ?, ?, ?, ?, ?, ?)');
  // Each device's last row is a missing CPU observation. Memory has a different
  // null pattern, including one device with only CPU and another with only memory.
  const facts = [
    ['D01', '接入交换机一', 'S1', 'LSW', [70.7, 18.5, 87.8, 76.6, 95.42], [74, 76]],
    ['D02', '接入交换机二', 'S1', 'ne.category.switch', [60, 60, 60, 60, 95.4], [null, null, null, null]],
    ['D03', '汇聚路由器一', 'S1', 'AR', [50, 70, 55, 81, 94], [45, 50, null, null, 55]],
    ['D04', '汇聚路由器二', 'S1', 'ne.category.router', [65, 75, 45, 71, 0], [0, null]],
    ['D05', '备用接入点', 'S1', 'AP', [null, null, null, null, null], [88, 92]],
    ['D06', '边界防火墙', 'S2', 'FW', [45, 60, 50, 57, 60], [50, 72]],
    ['D07', '核心交换机', 'S2', 'LSW', [51.2, 45.2, 50.6, 61.8, 67.6], [null, 44]],
  ];
  for (const [id, name, site, classification, values, memory] of facts) {
    device.run(id, name, 'T1', site, classification);
    for (const [day, value] of values.entries()) {
      const time = hour => new Date(Date.UTC(2026, 10, 29 + day, 16 + hour)).toISOString();
      const n = memory.length - 1;
      for (const [i, reading] of memory.entries()) {
        const cpu = i === n || value === null ? null : value + i - (n - 1) / 2;
        const mem = reading === null || reading === 0 ? reading : reading + [-5, 2, -9, 4, 0][day];
        sample.run(id, 'T1', time(i === n ? 9 : i * 2), cpu, mem, site, name);
      }
    }
  }
  // Same site, device and instant under another tenant. This observation must be excluded.
  sample.run('D05', 'T2', '2026-12-03T16:00:00.000Z', null, 100, 'S1', '备用接入点');
  return { device, sample };
}
