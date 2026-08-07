package com.brivo

import com.brivo.sdk.BrivoSDK
import com.brivo.sdk.BrivoSDKInitializationException
import com.brivo.sdk.access.BrivoSDKAccess
import com.brivo.sdk.enums.AccessPointCommunicationState
import com.brivo.sdk.enums.ServerRegion
import com.brivo.sdk.enums.UnlockStrategy
import com.brivo.sdk.localauthentication.BrivoSDKLocalAuthentication
import com.brivo.sdk.model.configuration.BrivoConfiguration
import com.brivo.sdk.model.BrivoError
import com.brivo.sdk.model.BrivoResult
import com.brivo.sdk.model.BrivoSDKApiState
import com.brivo.sdk.onair.interfaces.IOnRetrieveSDKLocallyStoredPassesListener
import com.brivo.sdk.onair.model.BrivoOnairPass
import com.brivo.sdk.onair.model.BrivoTokens
import com.brivo.sdk.onair.repository.BrivoSDKOnair
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.gson.Gson
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlin.coroutines.CoroutineContext
import com.brivo.sdk.logger.DefaultLoggerOutput


class BrivoSDKModule(reactApplicationContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactApplicationContext), CoroutineScope {

    private val job = SupervisorJob()
    override val coroutineContext: CoroutineContext = Dispatchers.IO + job

    private val BRIVO_SDK_ERROR: String = "BRIVO_SDK_ERROR"

    enum class EventNames{
        UnlockAccessPointUpdate,
        UnlockNearestAccessPointUpdate
    }

    private data class BrivoConfigurationInput(
        val clientId: String,
        val clientSecret: String,
        val useSDKStorage: Boolean,
        val useEuRegion: Boolean
    )

    override fun getName(): String = "BrivoSDKModule"

    // Single source of truth mapping the wire token (exported to JS via getConstants)
    // to the native UnlockStrategy. JS never hardcodes the token — it reads it from
    // BrivoSDKModule.getConstants().UnlockStrategy.
    private val unlockStrategyTokens: Map<String, UnlockStrategy> = mapOf(
        "ForceInternetUnlockForBrivoDoors" to UnlockStrategy.ForceInternetUnlockForBrivoDoors
    )

    // Exposes the recognized unlock-strategy tokens to JS so callers reference them
    // by name instead of hardcoding the wire string.
    override fun getConstants(): Map<String, Any> =
        mapOf("UnlockStrategy" to unlockStrategyTokens.keys.associateWith { it })

    @ReactMethod
    fun init(brivoConfigurationJSON: String?, promise: Promise) {
        try {
            val configInput = Gson().fromJson(
                brivoConfigurationJSON,
                BrivoConfigurationInput::class.java
            )

            if (configInput == null) {
                promise.reject(BRIVO_SDK_ERROR, "Invalid configuration JSON")
                return
            }
            
            val region = if (configInput.useEuRegion) ServerRegion.EUROPE else ServerRegion.UNITED_STATES

            val brivoConfiguration = BrivoConfiguration(
                configInput.clientId,
                configInput.clientSecret,
                configInput.useSDKStorage,
                region,
            )

            BrivoSDK.init(reactApplicationContext, brivoConfiguration)
            BrivoSDK.addLoggingOutput(DefaultLoggerOutput())

            val localAuthenticationTitle = "Please authenticate"
            val localAuthenticationMessage =
                "Please use your fingerprint or password to unlock door"
            val localAuthenticationNegativeButton = "Cancel"
            val localAuthenticationDescription = "Describe 2FA prompt"
            BrivoSDKLocalAuthentication.init(
                reactApplicationContext, localAuthenticationTitle, localAuthenticationMessage,
                localAuthenticationNegativeButton, localAuthenticationDescription
            )
            promise.resolve("SDK initialized successfully")
        } catch (e: BrivoSDKInitializationException) {
            promise.reject(BRIVO_SDK_ERROR, e.localizedMessage)
        } catch (e: Exception) {
            // Catch-all: a Gson failure here would otherwise leave the promise unsettled.
            promise.reject(BRIVO_SDK_ERROR, "Failed to initialize the SDK: ${e.localizedMessage}")
        }
    }

    @ReactMethod
    fun getVersion(promise: Promise) {
        promise.resolve(BrivoSDK.version)
    }

    @ReactMethod
    fun redeemPass(passId: String?, passCode: String?, promise: Promise) {

        if (passId.isNullOrBlank()) {
            promise.reject(BRIVO_SDK_ERROR, "Please enter a valid passId")
            return
        }

        if (passCode.isNullOrBlank()) {
            promise.reject(BRIVO_SDK_ERROR, "Please enter a valid passCode")
            return
        }
        launch {
            return@launch when (val result = BrivoSDKOnair.instance.redeemPass(passId, passCode)) {
                is BrivoSDKApiState.Failed -> {
                    promise.reject(result.brivoError.code.toString(), result.brivoError.message)
                }

                is BrivoSDKApiState.Success -> {
                    promise.resolve(Gson().toJson(result.data))
                }
            }
        }
    }

    @ReactMethod
    fun refreshPass(brivoTokensJSON: String?, promise: Promise) {
        // Gson throws synchronously, outside the coroutine; uncaught it leaves the promise unsettled.
        val brivoTokens = try {
            Gson().fromJson(brivoTokensJSON, BrivoTokens::class.java)
        } catch (e: Exception) {
            promise.reject(BRIVO_SDK_ERROR, "refreshPass received invalid JSON: ${e.localizedMessage}")
            return
        }

        // BrivoTokens fields are nullable with defaults, so unmatched keys yield an object of nulls.
        if (brivoTokens?.accessToken.isNullOrBlank()) {
            promise.reject(
                BRIVO_SDK_ERROR,
                "refreshPass could not find an access token. Expected accessToken/refreshToken. " +
                    "Pass the tokens object from a retrieved pass through unchanged."
            )
            return
        }

        launch {
            return@launch when (val result = BrivoSDKOnair.instance.refreshPass(brivoTokens)) {
                is BrivoSDKApiState.Failed -> {
                    promise.reject(result.brivoError.code.toString(), result.brivoError.message)
                }

                is BrivoSDKApiState.Success -> {
                    promise.resolve(Gson().toJson(result.data))
                }
            }
        }

    }


    private fun sendEvent(eventName: EventNames, params: String){
        reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName.name,params)
    }

    /** Emits failures as `{ "error": message }` so JS can tell them from the plain-string statuses. */
    private fun sendErrorEvent(eventName: EventNames, message: String) {
        val payload = Arguments.createMap().apply { putString("error", message) }
        reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName.name, payload)
    }

    @ReactMethod
    fun unlockAccessPoint(passId: String, accessPointId: String, unlockStrategy: String?){
        val strategy: UnlockStrategy?
        if (unlockStrategy != null) {
            strategy = unlockStrategyTokens[unlockStrategy]
            if (strategy == null) {
                // Fail loud: an unknown token is a caller bug, not a silent fallback to default.
                sendErrorEvent(EventNames.UnlockAccessPointUpdate, "Unknown unlockStrategy: $unlockStrategy")
                return
            }
        } else {
            strategy = null
        }
        val shouldContinueDefferedResult = CompletableDeferred<Boolean>()
        launch {
            BrivoSDKAccess.unlockAccessPoint(passId,accessPointId,
                shouldContinueUnlockOperation = {
                    shouldContinueDefferedResult.await()
                },
                unlockStrategy = strategy).collect{ result ->
                when(result.communicationState){
                    AccessPointCommunicationState.SCANNING -> {
                        sendEvent(EventNames.UnlockAccessPointUpdate, "Scanning")
                    }
                    AccessPointCommunicationState.AUTHENTICATE -> {
                        //Present 2FA
                    }
                    AccessPointCommunicationState.SHOULD_CONTINUE -> {
                        shouldContinueDefferedResult.complete(true)
                    }
                    AccessPointCommunicationState.CONNECTING -> {
                        //Handle if needed
//                        sendEvent(EventNames.UnlockAccessPointUpdate, "Connecting")
                    }
                    AccessPointCommunicationState.COMMUNICATING -> {
                        //Handle if needed
//                        sendEvent(EventNames.UnlockAccessPointUpdate, "Communicating")
                    }
                    AccessPointCommunicationState.SUCCESS -> {
                        sendEvent(EventNames.UnlockAccessPointUpdate, "Access point unlock successful")
                    }
                    AccessPointCommunicationState.ON_CLOSEST_READER -> {
                        //Handle if needed
                    }
                    AccessPointCommunicationState.FAILED -> {
                        sendErrorEvent(EventNames.UnlockAccessPointUpdate,
                            result.error?.message ?: "Unknown error"
                        )
                    }
                    AccessPointCommunicationState.SCANNING_COOLDOWN -> {
                        val message = result.error?.message?: "Unknown scan cooldown error"
                        // Was UnlockNearestAccessPointUpdate, so this unlock's listener never heard it.
                        sendErrorEvent(EventNames.UnlockAccessPointUpdate,
                            "$message ${result.scanCooldownDurationInSeconds} seconds"
                        )
                    }
                }
            }
        }
    }

    @ReactMethod
    fun unlockNearestAccessPoint(){
        val shouldContinueDefferedResult = CompletableDeferred<Boolean>()
        launch {
            BrivoSDKAccess.unlockNearestBLEAccessPoint(
                shouldContinueUnlockOperation = {
                    shouldContinueDefferedResult.await()
                }).collect{ result ->
                when(result.communicationState){
                    AccessPointCommunicationState.SCANNING -> {
                        sendEvent(EventNames.UnlockNearestAccessPointUpdate, "Scanning")
                    }
                    AccessPointCommunicationState.AUTHENTICATE -> {
                        //Present 2FA
                    }
                    AccessPointCommunicationState.SHOULD_CONTINUE -> {
                        shouldContinueDefferedResult.complete(true)
                    }
                    AccessPointCommunicationState.CONNECTING -> {
                        //Handle if needed
//                        sendEvent(EventNames.UnlockNearestAccessPointUpdate, "Connecting")
                    }
                    AccessPointCommunicationState.COMMUNICATING -> {
                        //Handle if needed
//                        sendEvent(EventNames.UnlockNearestAccessPointUpdate, "Communicating")
                    }
                    AccessPointCommunicationState.SUCCESS -> {
                        sendEvent(EventNames.UnlockNearestAccessPointUpdate, "Access point unlock successful")
                    }
                    AccessPointCommunicationState.ON_CLOSEST_READER -> {
                        //Handle if needed
                    }
                    AccessPointCommunicationState.FAILED -> {
                        sendErrorEvent(EventNames.UnlockNearestAccessPointUpdate,
                            result.error?.message ?: "Unknown error"
                        )
                    }
                    AccessPointCommunicationState.SCANNING_COOLDOWN -> {
                        val message = result.error?.message?: "Unknown scan cooldown error"
                        sendErrorEvent(EventNames.UnlockNearestAccessPointUpdate,
                            "$message ${result.scanCooldownDurationInSeconds} seconds"
                        )
                    }
                }
            }
        }
    }


    @ReactMethod
    fun retrieveSDKLocallyStoredPasses(promise: Promise) {
        // Wrapped so an SDK throw rejects rather than leaving the promise unsettled.
        try {
            when (val result = BrivoSDKOnair.instance.retrieveSDKLocallyStoredPasses()) {
                is BrivoSDKApiState.Failed -> {
                    promise.reject(result.brivoError.code.toString(), result.brivoError.message)
                }

                is BrivoSDKApiState.Success -> {
                    val passesMap = result.data
                    if (passesMap.isEmpty()) {
                        promise.resolve(null)
                    } else {
                        promise.resolve(Gson().toJson(passesMap.values))
                    }
                }
            }
        } catch (e: Exception) {
            promise.reject(BRIVO_SDK_ERROR, e.localizedMessage ?: "Failed to retrieve stored passes")
        }
    }

    override fun invalidate() {
        super.invalidate()
        job.cancel()
    }
}
