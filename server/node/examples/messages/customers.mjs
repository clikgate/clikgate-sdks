// Your own storage (a database in real life). Clikgate knows the IDs only.
const customers = new Map([['user_8841', { firstName: 'Ada', email: 'ada@shop.example', phone: '+2348030000000', deviceTokens: ['a-device-token'] }]]);

export const customer = async (id) => customers.get(id) ?? null;

export const forgetDevice = async (id, token) => {
  const found = customers.get(id);
  if (found) found.deviceTokens = found.deviceTokens.filter((item) => item !== token);
};
