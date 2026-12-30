import {
  isOrderStanding,
  type LifeOfOrder,
  type OrderId,
  type OrderToHoldBackKeeper,
  readOrderToHoldBack,
  type ScopeOfOrder,
  type WhatIsOrdered,
} from "../orders/order-to-hold-back.ts";

export type KeptOrder = { readonly life: LifeOfOrder; readonly ordered: WhatIsOrdered };

function isSameScope(one: ScopeOfOrder, other: ScopeOfOrder): boolean {
  if (one.kind !== "project" || other.kind !== "project") return one.kind === other.kind;
  return one.origin.organization === other.origin.organization && one.origin.project === other.origin.project;
}

export function keepOrdersToHoldBackIn(tables: {
  ordersToHoldBack: readonly KeptOrder[];
}): OrderToHoldBackKeeper {
  const changeLifeOfOrder = (id: OrderId, change: (life: LifeOfOrder) => LifeOfOrder) => {
    tables.ordersToHoldBack = tables.ordersToHoldBack.map((kept) =>
      kept.life.id === id ? { ...kept, life: change(kept.life) } : kept,
    );
  };
  return {
    recordOrderToHoldBack: ({ id, scope, since, ...ordered }) => {
      const isInTheWay = ({ life }: KeptOrder) =>
        life.id === id || (isOrderStanding(life) && isSameScope(life.scope, scope));
      if (tables.ordersToHoldBack.some(isInTheWay)) return;
      tables.ordersToHoldBack = [...tables.ordersToHoldBack, { life: { id, scope, since }, ordered }];
    },
    recordOwnerToldOfOrder: (id, ownerToldAt) => changeLifeOfOrder(id, (life) => ({ ownerToldAt, ...life })),
    recordNoticeOfOrderNotTaken: (id, lastNoticeNotTakenAt) =>
      changeLifeOfOrder(id, (life) => ({ ...life, lastNoticeNotTakenAt })),
    recordLiftOfOrder: (id, liftedAt) => changeLifeOfOrder(id, (life) => ({ liftedAt, ...life })),
    ordersToHoldBackOf: (scope) =>
      tables.ordersToHoldBack
        .filter(({ life }) => isSameScope(life.scope, scope))
        .map(({ life, ordered }) => readOrderToHoldBack(life, ordered)),
  };
}
