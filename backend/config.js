// ALL system parameters live here (problem statement, page 1). Change them here only.
module.exports = {
  HOSTS: 4,
  CORES: 16,            // physical cores per host
  RAM: 32,              // GB per host
  CPU_OVERCOMMIT: 1.5,  // RAM is never overcommitted
  get VCPU_CAP() { return this.CORES * this.CPU_OVERCOMMIT; }, // 24
  DEFAULT_POLICY: 'best-fit', // or 'first-fit'
  RATE_VCPU_HOUR: 3,    // INR per vCPU-hour
  RATE_GB_HOUR: 0.5,    // INR per GB-hour of RAM
  IMAGES: ['Ubuntu 22.04 LTS', 'Debian 12', 'CentOS Stream 9', 'Windows Server 2022', 'Alpine Linux 3.19']
};
