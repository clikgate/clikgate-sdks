// Your own storage (a database in real life). Clikgate knows the IDs only.
const customers = new Map([['user_8841', { firstName: 'Ada', email: 'ada@shop.example', phone: '+2348030000000' }]]);

export const customer = async (id) => customers.get(id) ?? null;
