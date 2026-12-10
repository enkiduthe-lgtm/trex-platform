type AccessProfile = { configured: boolean; grants: string[] | null };

export function orderPermissions(role: string, profile?: AccessProfile) {
  const allowed = (resource: string, action: string, roles: string[]) => {
    if (role === 'SUPER_ADMIN') return true;
    if (role === 'ADMIN' && profile?.configured) {
      return !!profile.grants?.includes(resource + '.VIEW') && !!profile.grants?.includes(resource + '.' + action);
    }
    return roles.includes(role);
  };
  return {
    create: allowed('ORDERS', 'CREATE', ['ADMIN']),
    edit: allowed('ORDERS', 'EDIT', ['ADMIN']),
    prepare: allowed('STOCK', 'EDIT', ['ADMIN', 'WAREHOUSE']),
    receiveStock: allowed('STOCK', 'CREATE', ['ADMIN', 'WAREHOUSE']),
    ship: allowed('SHIPPING', 'CREATE', ['ADMIN', 'WAREHOUSE']),
    verify: allowed('SHIPPING', 'CREATE', ['ADMIN', 'WAREHOUSE']),
    updateShipment: allowed('SHIPPING', 'APPROVE', ['ADMIN', 'WAREHOUSE']),
    viewShipping: allowed('SHIPPING', 'VIEW', ['ADMIN', 'WAREHOUSE']),
    viewCustomer: allowed('CUSTOMERS', 'VIEW', ['ADMIN']),
    createCustomerRecord: allowed('CUSTOMERS', 'CREATE', ['ADMIN']),
    editCustomerRecord: allowed('CUSTOMERS', 'EDIT', ['ADMIN']),
    removeCustomerTag: allowed('CUSTOMERS', 'DELETE', ['ADMIN']),
    createDealer: allowed('DEALERS', 'CREATE', ['ADMIN']),
    editDealer: allowed('DEALERS', 'EDIT', ['ADMIN']),
    approveDealer: allowed('DEALERS', 'APPROVE', ['ADMIN']),
    viewDealer: allowed('DEALERS', 'VIEW', ['ADMIN']),
    viewProducts: allowed('PRODUCTS', 'VIEW', ['ADMIN']),
    viewPrices: allowed('PRICES', 'VIEW', ['ADMIN']),
    transfers: allowed('FINANCE', 'VIEW', ['ADMIN']),
    approveTransfer: role==='SUPER_ADMIN',
    transferHistory: allowed('FINANCE', 'VIEW', []),
    createTransfer: role==='SUPER_ADMIN',
    editCollection: role==='SUPER_ADMIN',
    createExpense: allowed('FINANCE', 'CREATE', []),
    deleteExpense: allowed('FINANCE', 'DELETE', []),
    financeCreate: allowed('FINANCE', 'CREATE', []),
    financeEdit: allowed('FINANCE', 'EDIT', []),
    financeDelete: allowed('FINANCE', 'DELETE', []),
    financeApprove: allowed('FINANCE', 'APPROVE', []),
    currentCreate: allowed('CURRENT', 'CREATE', ['ADMIN','FINANCE']),
    viewOrders: allowed('ORDERS', 'VIEW', ['ADMIN']),
    supportCreate: allowed('SUPPORT', 'CREATE', ['ADMIN']),
    supportEdit: allowed('SUPPORT', 'EDIT', ['ADMIN']),
    supportMessage: allowed('SUPPORT', 'CREATE', ['ADMIN']),
    notificationCreate: allowed('NOTIFICATIONS', 'CREATE', ['ADMIN']),
    notificationRetry: allowed('NOTIFICATIONS', 'CREATE', ['ADMIN']),
    campaignCreate: allowed('CAMPAIGNS', 'CREATE', ['ADMIN']),
    campaignEdit: allowed('CAMPAIGNS', 'EDIT', ['ADMIN']),
    campaignApprove: allowed('CAMPAIGNS', 'APPROVE', ['ADMIN']),
    viewCommissions: allowed('COMMISSIONS', 'VIEW', ['ADMIN', 'FINANCE']),
  };
}
