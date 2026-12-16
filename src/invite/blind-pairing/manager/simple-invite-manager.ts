import type Hyperbee from 'hyperbee'
import { InviteManager } from './invite-manager.js'
import type { SharedBlindPairing } from './shared-blind-pairing.js'
import { nullCodec } from '../database/model/codecs.js'
import { fixed32 } from '@holepunch/compact-encoding'
import type { IInviteDatabase } from '../database/invite-datastore.js'

/**
 * A version of 'InviteManager' where the invite has no 'additional data' (only a key),
 * and the invitee sends only their key along with accepting the invite
 */
export class SimpleInviteManager extends InviteManager<Uint8Array, null> {
    constructor(
        sharedBlindPeering: SharedBlindPairing,
        inviteDatastore: IInviteDatabase<Uint8Array, null>,
        purpose: string
    ) {
        super(sharedBlindPeering, purpose, inviteDatastore, fixed32, nullCodec)
    }
}
