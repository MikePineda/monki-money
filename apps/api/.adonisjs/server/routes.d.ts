import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'health.ready': { paramsTuple?: []; params?: {} }
    'health.live': { paramsTuple?: []; params?: {} }
    'oauth_server.authorize': { paramsTuple?: []; params?: {} }
    'oauth_server.token': { paramsTuple?: []; params?: {} }
    'oauth_server.register': { paramsTuple?: []; params?: {} }
    'oauth_server.revoke': { paramsTuple?: []; params?: {} }
    'config.show': { paramsTuple?: []; params?: {} }
    'auth.signup': { paramsTuple?: []; params?: {} }
    'auth.login': { paramsTuple?: []; params?: {} }
    'auth.email.verify': { paramsTuple?: []; params?: {} }
    'auth.password.forgot': { paramsTuple?: []; params?: {} }
    'auth.password.reset': { paramsTuple?: []; params?: {} }
    'auth.invitations.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'auth.invitations.accept': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'auth.me': { paramsTuple?: []; params?: {} }
    'auth.logout': { paramsTuple?: []; params?: {} }
    'auth.logout_all': { paramsTuple?: []; params?: {} }
    'auth.email.resend': { paramsTuple?: []; params?: {} }
    'auth.email.verifyCode': { paramsTuple?: []; params?: {} }
    'me.update': { paramsTuple?: []; params?: {} }
    'me.notifications.show': { paramsTuple?: []; params?: {} }
    'me.notifications.update': { paramsTuple?: []; params?: {} }
    'oauth.requests.show': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'oauth.requests.deny': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'oauth.connections.index': { paramsTuple?: []; params?: {} }
    'oauth.connections.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.connections.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.requests.approve': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'households.store': { paramsTuple?: []; params?: {} }
    'household.restore': { paramsTuple?: []; params?: {} }
    'household.leave': { paramsTuple?: []; params?: {} }
    'household.show': { paramsTuple?: []; params?: {} }
    'household.update': { paramsTuple?: []; params?: {} }
    'household.members': { paramsTuple?: []; params?: {} }
    'household.export': { paramsTuple?: []; params?: {} }
    'household.delete': { paramsTuple?: []; params?: {} }
    'household.onboarding.complete': { paramsTuple?: []; params?: {} }
    'household.transferOwnership': { paramsTuple?: []; params?: {} }
    'household.invitations.index': { paramsTuple?: []; params?: {} }
    'household.invitations.store': { paramsTuple?: []; params?: {} }
    'household.invitations.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household.invitations.resend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household.linkedHolders.index': { paramsTuple?: []; params?: {} }
    'household.linkedHolders.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.index': { paramsTuple?: []; params?: {} }
    'accounts.store': { paramsTuple?: []; params?: {} }
    'accounts.reorder': { paramsTuple?: []; params?: {} }
    'accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.cards.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.cards.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'cardId': ParamValue} }
    'category_groups.index': { paramsTuple?: []; params?: {} }
    'category_groups.store': { paramsTuple?: []; params?: {} }
    'category_groups.reorder': { paramsTuple?: []; params?: {} }
    'category_groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'category_groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.index': { paramsTuple?: []; params?: {} }
    'categories.store': { paramsTuple?: []; params?: {} }
    'categories.reorder': { paramsTuple?: []; params?: {} }
    'categories.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.index': { paramsTuple?: []; params?: {} }
    'transactions.store': { paramsTuple?: []; params?: {} }
    'transactions.quick': { paramsTuple?: []; params?: {} }
    'transactions.suggestions': { paramsTuple?: []; params?: {} }
    'transactions.ids': { paramsTuple?: []; params?: {} }
    'transactions.bulkCategorize': { paramsTuple?: []; params?: {} }
    'transactions.bulkTags': { paramsTuple?: []; params?: {} }
    'transactions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.splits.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.store': { paramsTuple?: []; params?: {} }
    'transfers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payslips.index': { paramsTuple?: []; params?: {} }
    'payslips.store': { paramsTuple?: []; params?: {} }
    'payslips.candidates': { paramsTuple?: []; params?: {} }
    'payslips.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reports.month': { paramsTuple?: []; params?: {} }
    'reports.trend': { paramsTuple?: []; params?: {} }
    'reports.category': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reports.balances': { paramsTuple?: []; params?: {} }
    'reports.items': { paramsTuple?: []; params?: {} }
    'reports.merchants': { paramsTuple?: []; params?: {} }
    'reports.merchants.detail': { paramsTuple?: []; params?: {} }
    'tags.index': { paramsTuple?: []; params?: {} }
    'tags.show': { paramsTuple: [ParamValue]; params: {'tag': ParamValue} }
    'tags.update': { paramsTuple: [ParamValue]; params: {'tag': ParamValue} }
    'goals.index': { paramsTuple?: []; params?: {} }
    'goals.store': { paramsTuple?: []; params?: {} }
    'goals.reorder': { paramsTuple?: []; params?: {} }
    'goals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.projection': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.contributions.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.contributions.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.contributions.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'contributionId': ParamValue} }
    'insights.show': { paramsTuple: [ParamValue]; params: {'month': ParamValue} }
    'insights.generate': { paramsTuple: [ParamValue]; params: {'month': ParamValue} }
    'imports.index': { paramsTuple?: []; params?: {} }
    'imports.store': { paramsTuple?: []; params?: {} }
    'imports.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.classify': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.rows.bulk': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.rows.update': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'rowId': ParamValue} }
    'rules.index': { paramsTuple?: []; params?: {} }
    'rules.store': { paramsTuple?: []; params?: {} }
    'rules.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rules.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rules.apply': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.index': { paramsTuple?: []; params?: {} }
    'recurring.merchants': { paramsTuple?: []; params?: {} }
    'recurring.store': { paramsTuple?: []; params?: {} }
    'recurring.detect': { paramsTuple?: []; params?: {} }
    'recurring.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'uploads.presign': { paramsTuple?: []; params?: {} }
    'receipts.scan': { paramsTuple?: []; params?: {} }
    'receipts.matches': { paramsTuple?: []; params?: {} }
    'push.subscriptions.index': { paramsTuple?: []; params?: {} }
    'push.subscriptions.store': { paramsTuple?: []; params?: {} }
    'push.subscriptions.destroy': { paramsTuple?: []; params?: {} }
    'push.subscriptions.remove': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mcp.post': { paramsTuple?: []; params?: {} }
    'mcp.get': { paramsTuple?: []; params?: {} }
    'mcp.delete': { paramsTuple?: []; params?: {} }
    'oauth_server.metadata': { paramsTuple?: []; params?: {} }
    'oauth_server.resource_metadata': { paramsTuple?: []; params?: {} }
    'oauth_server.resource_metadata_mcp': { paramsTuple?: []; params?: {} }
    'spa.fallback': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  GET: {
    'health.ready': { paramsTuple?: []; params?: {} }
    'health.live': { paramsTuple?: []; params?: {} }
    'oauth_server.authorize': { paramsTuple?: []; params?: {} }
    'config.show': { paramsTuple?: []; params?: {} }
    'auth.invitations.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'auth.me': { paramsTuple?: []; params?: {} }
    'me.notifications.show': { paramsTuple?: []; params?: {} }
    'oauth.requests.show': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'oauth.connections.index': { paramsTuple?: []; params?: {} }
    'household.show': { paramsTuple?: []; params?: {} }
    'household.members': { paramsTuple?: []; params?: {} }
    'household.export': { paramsTuple?: []; params?: {} }
    'household.invitations.index': { paramsTuple?: []; params?: {} }
    'household.linkedHolders.index': { paramsTuple?: []; params?: {} }
    'accounts.index': { paramsTuple?: []; params?: {} }
    'accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'category_groups.index': { paramsTuple?: []; params?: {} }
    'categories.index': { paramsTuple?: []; params?: {} }
    'transactions.index': { paramsTuple?: []; params?: {} }
    'transactions.suggestions': { paramsTuple?: []; params?: {} }
    'transactions.ids': { paramsTuple?: []; params?: {} }
    'transactions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payslips.index': { paramsTuple?: []; params?: {} }
    'payslips.candidates': { paramsTuple?: []; params?: {} }
    'reports.month': { paramsTuple?: []; params?: {} }
    'reports.trend': { paramsTuple?: []; params?: {} }
    'reports.category': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reports.balances': { paramsTuple?: []; params?: {} }
    'reports.items': { paramsTuple?: []; params?: {} }
    'reports.merchants': { paramsTuple?: []; params?: {} }
    'reports.merchants.detail': { paramsTuple?: []; params?: {} }
    'tags.index': { paramsTuple?: []; params?: {} }
    'tags.show': { paramsTuple: [ParamValue]; params: {'tag': ParamValue} }
    'goals.index': { paramsTuple?: []; params?: {} }
    'goals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.projection': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.contributions.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'insights.show': { paramsTuple: [ParamValue]; params: {'month': ParamValue} }
    'imports.index': { paramsTuple?: []; params?: {} }
    'imports.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rules.index': { paramsTuple?: []; params?: {} }
    'recurring.index': { paramsTuple?: []; params?: {} }
    'recurring.merchants': { paramsTuple?: []; params?: {} }
    'receipts.matches': { paramsTuple?: []; params?: {} }
    'push.subscriptions.index': { paramsTuple?: []; params?: {} }
    'mcp.get': { paramsTuple?: []; params?: {} }
    'oauth_server.metadata': { paramsTuple?: []; params?: {} }
    'oauth_server.resource_metadata': { paramsTuple?: []; params?: {} }
    'oauth_server.resource_metadata_mcp': { paramsTuple?: []; params?: {} }
    'spa.fallback': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  HEAD: {
    'health.ready': { paramsTuple?: []; params?: {} }
    'health.live': { paramsTuple?: []; params?: {} }
    'oauth_server.authorize': { paramsTuple?: []; params?: {} }
    'config.show': { paramsTuple?: []; params?: {} }
    'auth.invitations.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'auth.me': { paramsTuple?: []; params?: {} }
    'me.notifications.show': { paramsTuple?: []; params?: {} }
    'oauth.requests.show': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'oauth.connections.index': { paramsTuple?: []; params?: {} }
    'household.show': { paramsTuple?: []; params?: {} }
    'household.members': { paramsTuple?: []; params?: {} }
    'household.export': { paramsTuple?: []; params?: {} }
    'household.invitations.index': { paramsTuple?: []; params?: {} }
    'household.linkedHolders.index': { paramsTuple?: []; params?: {} }
    'accounts.index': { paramsTuple?: []; params?: {} }
    'accounts.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'category_groups.index': { paramsTuple?: []; params?: {} }
    'categories.index': { paramsTuple?: []; params?: {} }
    'transactions.index': { paramsTuple?: []; params?: {} }
    'transactions.suggestions': { paramsTuple?: []; params?: {} }
    'transactions.ids': { paramsTuple?: []; params?: {} }
    'transactions.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payslips.index': { paramsTuple?: []; params?: {} }
    'payslips.candidates': { paramsTuple?: []; params?: {} }
    'reports.month': { paramsTuple?: []; params?: {} }
    'reports.trend': { paramsTuple?: []; params?: {} }
    'reports.category': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reports.balances': { paramsTuple?: []; params?: {} }
    'reports.items': { paramsTuple?: []; params?: {} }
    'reports.merchants': { paramsTuple?: []; params?: {} }
    'reports.merchants.detail': { paramsTuple?: []; params?: {} }
    'tags.index': { paramsTuple?: []; params?: {} }
    'tags.show': { paramsTuple: [ParamValue]; params: {'tag': ParamValue} }
    'goals.index': { paramsTuple?: []; params?: {} }
    'goals.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.projection': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.contributions.index': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'insights.show': { paramsTuple: [ParamValue]; params: {'month': ParamValue} }
    'imports.index': { paramsTuple?: []; params?: {} }
    'imports.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rules.index': { paramsTuple?: []; params?: {} }
    'recurring.index': { paramsTuple?: []; params?: {} }
    'recurring.merchants': { paramsTuple?: []; params?: {} }
    'receipts.matches': { paramsTuple?: []; params?: {} }
    'push.subscriptions.index': { paramsTuple?: []; params?: {} }
    'mcp.get': { paramsTuple?: []; params?: {} }
    'oauth_server.metadata': { paramsTuple?: []; params?: {} }
    'oauth_server.resource_metadata': { paramsTuple?: []; params?: {} }
    'oauth_server.resource_metadata_mcp': { paramsTuple?: []; params?: {} }
    'spa.fallback': { paramsTuple: [...ParamValue[]]; params: {'*': ParamValue[]} }
  }
  POST: {
    'oauth_server.token': { paramsTuple?: []; params?: {} }
    'oauth_server.register': { paramsTuple?: []; params?: {} }
    'oauth_server.revoke': { paramsTuple?: []; params?: {} }
    'auth.signup': { paramsTuple?: []; params?: {} }
    'auth.login': { paramsTuple?: []; params?: {} }
    'auth.email.verify': { paramsTuple?: []; params?: {} }
    'auth.password.forgot': { paramsTuple?: []; params?: {} }
    'auth.password.reset': { paramsTuple?: []; params?: {} }
    'auth.invitations.accept': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'auth.logout': { paramsTuple?: []; params?: {} }
    'auth.logout_all': { paramsTuple?: []; params?: {} }
    'auth.email.resend': { paramsTuple?: []; params?: {} }
    'auth.email.verifyCode': { paramsTuple?: []; params?: {} }
    'oauth.requests.deny': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'oauth.requests.approve': { paramsTuple: [ParamValue]; params: {'requestId': ParamValue} }
    'households.store': { paramsTuple?: []; params?: {} }
    'household.restore': { paramsTuple?: []; params?: {} }
    'household.leave': { paramsTuple?: []; params?: {} }
    'household.delete': { paramsTuple?: []; params?: {} }
    'household.onboarding.complete': { paramsTuple?: []; params?: {} }
    'household.transferOwnership': { paramsTuple?: []; params?: {} }
    'household.invitations.store': { paramsTuple?: []; params?: {} }
    'household.invitations.resend': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.store': { paramsTuple?: []; params?: {} }
    'accounts.cards.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'category_groups.store': { paramsTuple?: []; params?: {} }
    'categories.store': { paramsTuple?: []; params?: {} }
    'transactions.store': { paramsTuple?: []; params?: {} }
    'transactions.quick': { paramsTuple?: []; params?: {} }
    'transactions.bulkCategorize': { paramsTuple?: []; params?: {} }
    'transactions.bulkTags': { paramsTuple?: []; params?: {} }
    'transfers.store': { paramsTuple?: []; params?: {} }
    'payslips.store': { paramsTuple?: []; params?: {} }
    'goals.store': { paramsTuple?: []; params?: {} }
    'goals.contributions.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'insights.generate': { paramsTuple: [ParamValue]; params: {'month': ParamValue} }
    'imports.store': { paramsTuple?: []; params?: {} }
    'imports.classify': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.confirm': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'rules.store': { paramsTuple?: []; params?: {} }
    'rules.apply': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.store': { paramsTuple?: []; params?: {} }
    'recurring.detect': { paramsTuple?: []; params?: {} }
    'uploads.presign': { paramsTuple?: []; params?: {} }
    'receipts.scan': { paramsTuple?: []; params?: {} }
    'push.subscriptions.store': { paramsTuple?: []; params?: {} }
    'mcp.post': { paramsTuple?: []; params?: {} }
  }
  PATCH: {
    'me.update': { paramsTuple?: []; params?: {} }
    'me.notifications.update': { paramsTuple?: []; params?: {} }
    'oauth.connections.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household.update': { paramsTuple?: []; params?: {} }
    'accounts.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'category_groups.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'tags.update': { paramsTuple: [ParamValue]; params: {'tag': ParamValue} }
    'goals.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.rows.bulk': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.rows.update': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'rowId': ParamValue} }
    'rules.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  DELETE: {
    'oauth.connections.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household.invitations.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'household.linkedHolders.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'accounts.cards.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'cardId': ParamValue} }
    'category_groups.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'categories.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transactions.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'transfers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'payslips.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.contributions.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'contributionId': ParamValue} }
    'rules.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'recurring.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'push.subscriptions.destroy': { paramsTuple?: []; params?: {} }
    'push.subscriptions.remove': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'mcp.delete': { paramsTuple?: []; params?: {} }
  }
  PUT: {
    'accounts.reorder': { paramsTuple?: []; params?: {} }
    'category_groups.reorder': { paramsTuple?: []; params?: {} }
    'categories.reorder': { paramsTuple?: []; params?: {} }
    'transactions.splits.update': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'goals.reorder': { paramsTuple?: []; params?: {} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}