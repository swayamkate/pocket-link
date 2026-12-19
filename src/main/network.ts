import os from 'os';

const VIRTUAL_ADAPTER_PATTERN =
  /(docker|vbox|virtualbox|vmware|vmnet|wsl|vethernet|hyper-v|virbr|tailscale|zerotier|\bwg\d*\b|^tun\d*|^tap\d*|hamachi|^utun\d*|^awdl\d*|^llw\d*|^bridge\d*|^br-|^veth|^lo$)/i;

function getAddressPriority(address: string): number {
  if (address.startsWith('192.168.')) return 1;
  if (address.startsWith('10.')) return 2;

  const parts = address.split('.').map(Number);
  if (parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) {
    return 3;
  }

  return 4;
}

export function getLanIp(): string {
  const interfaces = os.networkInterfaces();
  const candidates: Array<{ address: string; priority: number }> = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries || VIRTUAL_ADAPTER_PATTERN.test(name)) {
      continue;
    }

    for (const entry of entries) {
      if (String(entry.family) !== 'IPv4' || entry.internal) {
        continue;
      }

      candidates.push({
        address: entry.address,
        priority: getAddressPriority(entry.address)
      });
    }
  }

  if (candidates.length === 0) {
    return '127.0.0.1';
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0].address;
}
