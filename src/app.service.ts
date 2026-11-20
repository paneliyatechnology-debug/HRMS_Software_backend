import { Injectable } from '@nestjs/common';
import os from 'os';

@Injectable()
export class AppService {
  getStatus() {
    return {
      name: 'Paneliya Enterprise HRMS API',
      status: 'online',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      architecture: 'Clean Architecture (Modular)',
      documentation: '/api/docs',
    };
  }

  getNetworkInfo() {
    let localIp = '127.0.0.1';

    for (const interfaces of Object.values(os.networkInterfaces())) {
      const address = interfaces?.find(
        (network) => network.family === 'IPv4' && !network.internal,
      );
      if (address) {
        localIp = address.address;
        break;
      }
    }

    return {
      ip: localIp,
      localUrl: 'http://localhost:3000',
      mobileUrl: `http://${localIp}:3000`,
      backendUrl: `http://${localIp}:4000`,
    };
  }
}
