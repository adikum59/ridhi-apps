import { createLab } from './core.ts';
import { peopleGroup } from './group-people.ts';
import { shopfloorGroup } from './group-shopfloor.ts';
import { stockGroup } from './group-stock.ts';
import { mastersGroup } from './group-masters.ts';
import { ordersGroup } from './group-orders.ts';

export const GROUPS = [peopleGroup, shopfloorGroup, stockGroup, mastersGroup, ordersGroup];
export const makeLab = () => createLab(GROUPS);
