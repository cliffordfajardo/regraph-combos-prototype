export type DeviceType = "laptop" | "desktop" | "phone" | "printer" | "server" | "iot" | "router";

export interface Device {
  id: string;
  ip: string;
  type: DeviceType;
  alert: boolean;
  city: string;
  subnet: string;
}

export interface Subnet {
  id: string;
  cidr: string;
  devices: Device[];
}

export interface City {
  id: string;
  name: string;
  ip: string;
  subnets: Subnet[];
}

export interface NetLink {
  id: string;
  from: string;
  to: string;
  kind: "lan" | "wan" | "hub";
  label?: string;
}

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const TYPES: DeviceType[] = ["laptop", "desktop", "phone", "printer", "server", "iot", "laptop", "desktop"];

interface SubnetSpec {
  cidr: string;
  hosts: number[];
  types?: DeviceType[];
  alerts?: number[];
}

const CITY_SPECS: { name: string; ip: string; subnets: SubnetSpec[] }[] = [
  {
    name: "London",
    ip: "56.35.38.237",
    subnets: [
      { cidr: "10.12.4.0", hosts: [2, 17, 23, 88], alerts: [23] },
      { cidr: "10.12.9.0", hosts: [5, 9, 41, 120, 201] },
    ],
  },
  {
    name: "Edinburgh",
    ip: "151.44.89.160",
    subnets: [
      { cidr: "192.168.195.0", hosts: [4, 31, 77, 140] },
      { cidr: "192.168.205.0", hosts: [12, 65, 199] },
      {
        cidr: "192.168.91.0",
        hosts: [5, 109, 114, 158, 63, 235],
        types: ["laptop", "laptop", "desktop", "phone", "server", "printer"],
        alerts: [109],
      },
    ],
  },
  {
    name: "Boston",
    ip: "65.252.70.244",
    subnets: [
      { cidr: "172.16.20.0", hosts: [3, 44, 90, 131] },
      { cidr: "172.16.33.0", hosts: [8, 62, 250], alerts: [62] },
    ],
  },
  {
    name: "Paris",
    ip: "134.58.218.94",
    subnets: [
      { cidr: "10.40.1.0", hosts: [10, 27, 36, 99, 154] },
      { cidr: "10.40.7.0", hosts: [2, 71, 180] },
    ],
  },
  {
    name: "New York",
    ip: "64.71.194.206",
    subnets: [
      { cidr: "10.80.2.0", hosts: [6, 14, 52, 87, 133, 222], alerts: [87] },
      { cidr: "10.80.14.0", hosts: [21, 58, 101, 176] },
      { cidr: "10.80.21.0", hosts: [7, 49, 210] },
    ],
  },
  {
    name: "Cambridge",
    ip: "140.211.152.43",
    subnets: [
      { cidr: "192.168.12.0", hosts: [11, 38, 95, 160] },
      { cidr: "192.168.40.0", hosts: [19, 73, 244] },
    ],
  },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export const CENTRAL = { id: "central", name: "Central Server", ip: "181.13.51.159" };

export const cities: City[] = CITY_SPECS.map((c, ci) => {
  const cityId = slug(c.name);
  return {
    id: cityId,
    name: c.name,
    ip: c.ip,
    subnets: c.subnets.map((s, si) => {
      const subnetId = `${cityId}-${slug(s.cidr)}`;
      const prefix = s.cidr.slice(0, s.cidr.lastIndexOf("."));
      return {
        id: subnetId,
        cidr: s.cidr,
        devices: s.hosts.map((h, hi) => ({
          id: `d-${slug(prefix)}-${h}`,
          ip: `${prefix}.${h}`,
          type: s.types?.[hi] ?? TYPES[(ci * 3 + si * 2 + hi) % TYPES.length]!,
          alert: s.alerts?.includes(h) ?? false,
          city: c.name,
          subnet: s.cidr,
        })),
      };
    }),
  };
});

export const devices: Device[] = cities.flatMap((c) => c.subnets.flatMap((s) => s.devices));

const byIp = new Map(devices.map((d) => [d.ip, d]));
const dev = (ip: string) => byIp.get(ip)!.id;

function buildLinks(): NetLink[] {
  const rand = rng(20260927);
  const links: NetLink[] = [];
  const add = (from: string, to: string, kind: NetLink["kind"], label?: string) =>
    links.push({ id: `l${links.length}`, from, to, kind, label });

  for (const c of cities) {
    for (const s of c.subnets) {
      const d = s.devices;
      for (let i = 1; i < d.length; i++) {
        const j = rand() < 0.65 ? 0 : Math.floor(rand() * i);
        add(d[i]!.id, d[j]!.id, "lan");
      }
    }
    for (let i = 1; i < c.subnets.length; i++) {
      const a = c.subnets[i - 1]!.devices;
      const b = c.subnets[i]!.devices;
      add(a[Math.floor(rand() * a.length)]!.id, b[Math.floor(rand() * b.length)]!.id, "lan");
    }
  }

  add(dev("10.12.4.2"), dev("192.168.91.109"), "wan", "120 Mbps");
  add(dev("10.12.9.41"), dev("192.168.91.5"), "wan");
  add(dev("192.168.195.31"), dev("192.168.91.114"), "lan");
  add(dev("192.168.205.65"), dev("192.168.91.158"), "lan");
  add(dev("192.168.195.77"), dev("192.168.91.109"), "lan");
  add(dev("192.168.205.12"), dev("192.168.91.109"), "lan");

  const wan: [string, string, string?][] = [
    ["172.16.20.44", "10.12.9.120"],
    ["172.16.33.8", "10.80.2.14", "40 Mbps"],
    ["10.40.1.27", "10.12.4.17"],
    ["10.40.7.71", "192.168.12.38"],
    ["10.80.14.58", "10.40.1.99"],
    ["10.80.21.49", "172.16.20.131"],
    ["192.168.40.73", "10.80.2.87"],
    ["192.168.12.95", "192.168.195.140"],
    ["10.80.2.222", "10.12.9.201"],
  ];
  for (const [a, b, label] of wan) add(dev(a), dev(b), "wan", label);

  const hubTargets = [
    "192.168.91.63",
    "192.168.91.235",
    "10.12.4.88",
    "172.16.20.3",
    "10.40.1.10",
    "10.80.14.101",
    "10.80.2.6",
    "192.168.12.11",
    "192.168.205.199",
  ];
  for (const ip of hubTargets) add(CENTRAL.id, dev(ip), "hub");
  return links;
}

export const links: NetLink[] = buildLinks();
