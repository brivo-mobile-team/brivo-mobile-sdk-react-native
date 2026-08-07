import React, { Component } from 'react';
import { SectionList, StyleSheet, Text, TouchableOpacity, View, ActivityIndicator } from 'react-native';
import BrivoSDK from './BrivoSDK';

export default class PassesScreen extends Component {
    constructor(props) {
        super(props);
        // Guards against the navigation 'focus' listener calling retrieveData()
        // before BrivoSDK.init(...) has resolved.
        this.sdkInitialized = false;
        this.state = {
            isLoading: true,
            sdkVersion: "",
            dataSource: []
        };
    }

    retrieveData = () => {
        BrivoSDK.retrieveSDKLocallyStoredPasses()
            .then(passes => {
                // Show what's stored right away, then swap in the refreshed copies.
                this.setState({
                    dataSource: passes
                });
                return this.refreshData(passes)
            })
            .catch((error) => {
                alert(error)
                this.setState({
                    ...this.state, isLoading: false
                })
            });
            this.getVersion()

    };

    getVersion = () => {
        BrivoSDK.getVersion()
        .then(result => {
            this.setState({
                sdkVersion : result
            })
        })
    }

    // Passes are an argument, not state: setState is batched, so this.state was still the old [].
    refreshData = (passes) => {
        return Promise.all(
            passes.map(pass =>
                // Credentials are optional; refreshPass rejects rather than map throwing.
                BrivoSDK.refreshPass(pass.brivoOnairPassCredentials?.tokens)
                    .catch(error => {
                        // A failed refresh is transient, so keep the stored copy. This is not the
                        // revoked case: revocation resolves null, it does not reject.
                        console.error("Error refreshing pass for account:", pass.accountName, error);
                        return pass;
                    })
            )
        ).then(refreshedPasses => {
            // A null entry is the SDK reporting it evicted that pass (revoked / no longer valid).
            // Substituting the pre-refresh copy here would put a pass back on screen that storage
            // no longer holds, so drop it instead.
            // One setState with the resolved array; per-pass writes could overwrite each other.
            this.setState({ dataSource: refreshedPasses.filter(Boolean), isLoading: false });
        });
    }

    componentDidMount() {
        this.unlockAccessPointListener = BrivoSDK.addListener(
            BrivoSDK.EventNames.unlockAccessPointUpdate,
            (data) => {
              console.log('UnlockAccessPointUpdate event received:', data);
              this.setState({ isLoading: false });
              if (data.error) {
                alert(`Error: ${data.error}`);
              } else {
                alert(`${data}`);
              }
            }
          );

          this.unlockNearestAccessPointListener = BrivoSDK.addListener(
            BrivoSDK.EventNames.unlockNearestAccessPointUpdate,
            (data) => {
              console.log('UnlockNearestAccessPointUpdate event received:', data);

              this.setState({ isLoading: false });
              if (data.error) {
                alert(`Error: ${data.error}`);
              } else {
                alert(`${data}`);
              }
            }
          );
        this._unsubscribe = this.props.navigation.addListener('focus', () => {
            if (this.sdkInitialized) {
                this.retrieveData()
            }
        });
        BrivoSDK.init({
            clientId: "<clientID>",
            clientSecret: "<clientSecret>",
            useSDKStorage: true,
            useEuRegion: false,
        })
            .then(result => {
                this.sdkInitialized = true;
                this.retrieveData()
            })
            .catch((error) => {
                alert(error)
                this.setState({ isLoading: false })
            });
    }

    componentWillUnmount() {
        if (this.unlockAccessPointListener) {
            this.unlockAccessPointListener.remove();
          }
          if (this.unlockNearestAccessPointListener) {
            this.unlockNearestAccessPointListener.remove();
          }
        this._unsubscribe();
    }

    onUnlockMagicDoor = () => {
        this.setState({ isLoading: true });
        BrivoSDK.unlockNearestAccessPoint();
    }

    onAccessPointClicked = (item, unlockStrategy = null) => {
        this.setState({ isLoading: true });

        // unlockStrategy is optional. Omit it (or pass null) for the default behavior, or a
        // token from the native-owned constants to override — e.g.
        // BrivoSDK.UnlockStrategy.ForceInternetUnlockForBrivoDoors.
        BrivoSDK.unlockAccessPoint(item.passId, item.id.toString(), unlockStrategy);
    }

    render() {
        console.log("State ", this.state)
        let sections = []
        if (this.state.dataSource) {
            sections = this.state.dataSource.flatMap((item) =>{
                if(item && item.sites){
                    return item.sites.map((site) => {
                        return{
                            title: site.siteName,
                            data: site.accessPoints.map((accessPoint) => { return { ...accessPoint, passId: item.pass } })
                        }
                    })
                }
                return [];
            })
        }
        console.log("Sections ", sections)
        return (

            <View style={passesScreenStyles.container}>
                {!sections || sections.length === 0
                    ? <Text style={passesScreenStyles.noPassesText}>Please redeem a pass</Text>
                    :
                    <TouchableOpacity onPress={() => this.onUnlockMagicDoor()} style={passesScreenStyles.magicDoorBtn}>
                        <Text style={passesScreenStyles.redeemPassBtnText}>MAGIC DOOR</Text>
                    </TouchableOpacity>
                }
                <SectionList
                    sections={sections}
                    renderItem={({ item }) => <Text style={passesScreenStyles.item} onPress={() => this.onAccessPointClicked(item)} >{item.name}</Text>}
                    renderSectionHeader={({ section }) => <Text style={passesScreenStyles.sectionHeader}>{section.title}</Text>}
                    keyExtractor={(item, index) => index}
                />
                <TouchableOpacity onPress={() => this.props.navigation.navigate('RedeemPassScreen')} style={passesScreenStyles.redeemPassBtn}>
                    <Text style={passesScreenStyles.redeemPassBtnText}>ADD PASS</Text>
                </TouchableOpacity>
                <Text style={passesScreenStyles.versionText}>Version {this.state.sdkVersion}</Text>

                {this.state.isLoading &&
                    <View style={passesScreenStyles.loading}>
                        <ActivityIndicator size='large' color="#fb5b5a" />
                    </View>
                }
            </View>
        );
    }
}

const passesScreenStyles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#465881",
    },
    sectionHeader: {
        paddingTop: 2,
        paddingLeft: 10,
        paddingRight: 10,
        backgroundColor: '#003f5c',
        paddingBottom: 2,
        fontSize: 18,
        color: "#fb5b5a",
        fontWeight: 'bold',
    },
    item: {
        padding: 10,
        fontSize: 14,
        color: "white",
        height: 44,
    },
    redeemPassBtn: {
        width: "100%",
        backgroundColor: "#fb5b5a",
        height: 50,
        alignItems: "center",
        justifyContent: "center",
        marginTop: 10,
        marginBottom: 40
    },
    versionText:{
        width: "100%",
        height: 25,
        alignItems:"center",
        marginTop: 0,
        marginBottom: 0
    },
    magicDoorBtn: {
        width: "100%",
        backgroundColor: "#fb5b5a",
        height: 50,
        alignItems: "center",
        justifyContent: "center",
    },
    redeemPassBtnText: {
        color: "white"
    },
    noPassesText: {
        width: "100%",
        textAlign: 'center',
        color: "white",
        padding: 20,
        alignItems: "center",
        fontSize: 20,
    },
    loading: {
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        alignItems: 'center',
        justifyContent: 'center'
    }
})
